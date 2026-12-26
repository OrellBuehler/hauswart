// Package process runs a job on hostile input (a PDF, a spreadsheet) in a process of its own: the same program started
// again, which sets its own limits before it reads anything. A library without bounds can then take neither all the
// time nor all the memory of the server.
//
// Three bounds: the kernel's (CPU time, data segment, no core dumps), the child's own watch over its memory and time, and
// the server's watch and timer here.
package process

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"runtime"
	"runtime/debug"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"github.com/orellbuehler/hauswart/internal/logs"
)

// Job reads what it was given and writes its answer. It runs in the child.
type Job func(stdin io.Reader, stdout io.Writer, args []string) error

var jobs = map[string]Job{}

// Register names a job, from an init function.
func Register(name string, job Job) { jobs[name] = job }

// Limits bound one job.
type Limits struct {
	// Timeout is the wall-clock time.
	Timeout time.Duration
	// CPU is the kernel's limit on processor time, set above Timeout.
	CPU time.Duration
	// RSS is the resident memory (swap counted) beyond which the child is killed.
	RSS int64
	// Data is the kernel's limit on the data segment, set well above RSS.
	Data int64
	// Output is the most it may write.
	Output int64
}

// The ways a job can end without an answer.
const (
	Timeout = "timeout"
	Memory  = "memory"
	Failed  = "failed"
	// Busy: the queue is full, or the child cannot be started.
	Busy = "busy"
)

// Error says how a job ended.
type Error struct{ Failure string }

func (e *Error) Error() string { return "the job did not finish: " + e.Failure }

// Kind names the error in a log.
func (e *Error) Kind() string { return "process." + e.Failure }

const (
	childArg   = "__job"
	exitFailed = 1
	// The Go runtime ends with 2 when it cannot get memory (or runs out of stack).
	exitRuntime = 2
	exitLimits  = 97
	exitTimeout = 98
	// How often the child's memory is read.
	watchEvery = 25 * time.Millisecond
)

// Main runs the job and ends the process when it was started for one. Every program that runs jobs calls it first: main
// and TestMain.
func Main() {
	if len(os.Args) > 1 && os.Args[1] == childArg {
		os.Exit(child(os.Args[2:]))
	}
}

// child is `__job <name> <cpu seconds> <data bytes> <rss bytes> <timeout ms> [args...]`.
func child(args []string) (code int) {
	if len(args) < 5 {
		return exitFailed
	}
	var n [4]int64
	for i := range n {
		v, err := strconv.ParseInt(args[i+1], 10, 64)
		if err != nil || v <= 0 {
			return exitFailed
		}
		n[i] = v
	}
	cpu, data, rss, deadline := n[0], n[1], n[2], time.Now().Add(time.Duration(n[3])*time.Millisecond)
	if limit(unix.RLIMIT_CPU, cpu) != nil || limit(unix.RLIMIT_DATA, data) != nil || limit(unix.RLIMIT_CORE, 0) != nil {
		return exitLimits
	}
	job, ok := jobs[args[0]]
	if !ok {
		return exitFailed
	}
	runtime.GOMAXPROCS(1)
	debug.SetMemoryLimit(rss / 2)
	go func() {
		for range time.Tick(watchEvery) {
			if held, ok := resident("self"); ok && held > rss {
				syscall.Kill(os.Getpid(), syscall.SIGKILL)
			}
			if time.Now().After(deadline) {
				os.Exit(exitTimeout)
			}
		}
	}()
	// A panic is a failure of the job, not of memory; nothing is printed about the input.
	defer func() {
		if recover() != nil {
			code = exitFailed
		}
	}()
	if err := job(os.Stdin, os.Stdout, args[5:]); err != nil {
		return exitFailed
	}
	return 0
}

// limit sets a limit to what is wanted or the hard limit that was inherited, whichever is lower.
func limit(resource int, want int64) error {
	var current unix.Rlimit
	if err := unix.Getrlimit(resource, &current); err != nil {
		return err
	}
	v := min(uint64(want), current.Max)
	return unix.Setrlimit(resource, &unix.Rlimit{Cur: v, Max: v})
}

// resident is the memory a process holds, resident and swapped out together; false once it is gone or where there is no
// /proc (then only the timer applies).
func resident(pid string) (int64, bool) {
	status, err := os.ReadFile("/proc/" + pid + "/status")
	if err != nil {
		return 0, false
	}
	var total int64
	found := false
	for line := range strings.Lines(string(status)) {
		key, value, _ := strings.Cut(line, ":")
		if key != "VmRSS" && key != "VmSwap" {
			continue
		}
		if f := strings.Fields(value); len(f) > 0 {
			kb, err := strconv.ParseInt(f[0], 10, 64)
			if err == nil {
				total, found = total+kb*1024, true
			}
		}
	}
	return total, found
}

// Runner runs the jobs of one name, a few at once.
type Runner struct {
	name      string
	limits    Limits
	slots     chan struct{}
	waiting   atomic.Int32
	maxQueued int32
}

// NewRunner: at most concurrent jobs run, at most queued more wait; beyond that a job is busy at once.
func NewRunner(name string, limits Limits, concurrent, queued int) *Runner {
	return &Runner{name: name, limits: limits, slots: make(chan struct{}, concurrent), maxQueued: int32(queued)}
}

// Run starts the job with input on its standard input and returns what it wrote. The error is an *Error, or the
// context's while the job waits for its turn.
func (r *Runner) Run(ctx context.Context, input []byte, args ...string) ([]byte, error) {
	select {
	case r.slots <- struct{}{}:
	default:
		if r.waiting.Add(1) > r.maxQueued {
			r.waiting.Add(-1)
			return nil, &Error{Busy}
		}
		defer r.waiting.Add(-1)
		select {
		case r.slots <- struct{}{}:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	defer func() { <-r.slots }()
	return r.run(input, args)
}

var executable = sync.OnceValues(os.Executable)

var oomLogged sync.Once

func (r *Runner) run(input []byte, args []string) ([]byte, error) {
	exe, err := executable()
	if err != nil {
		logs.Error(r.name+".child_missing", err)
		return nil, &Error{Busy}
	}
	l := r.limits
	number := func(v int64) string { return strconv.FormatInt(v, 10) }
	cpuSeconds := max(1, int64(l.CPU/time.Second))
	cmd := exec.Command(exe, append([]string{childArg, r.name, number(cpuSeconds), number(l.Data),
		number(l.RSS), number(max(1, l.Timeout.Milliseconds()))}, args...)...)
	// Nowhere near the server's files, and with nothing of its environment. What it prints is not read.
	cmd.Dir, cmd.Env = "/", []string{}
	cmd.Stdin = bytes.NewReader(input)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, fmt.Errorf("%s: %w", r.name, err)
	}
	if err := cmd.Start(); err != nil {
		logs.Error(r.name+".child_missing", err)
		return nil, &Error{Busy}
	}
	pid := strconv.Itoa(cmd.Process.Pid)
	// Ask the kernel to kill the child first when memory runs out.
	if err := os.WriteFile("/proc/"+pid+"/oom_score_adj", []byte("1000"), 0); err != nil && !errors.Is(err, fs.ErrNotExist) {
		oomLogged.Do(func() { logs.Error(r.name+".oom_score_unavailable", err) })
	}

	var killed atomic.Pointer[string]
	kill := func(reason string) {
		if killed.CompareAndSwap(nil, &reason) {
			if err := cmd.Process.Kill(); err != nil && !errors.Is(err, os.ErrProcessDone) {
				logs.Error(r.name+".child_not_killed", err)
			}
		}
	}
	timer := time.AfterFunc(l.Timeout, func() { kill(Timeout) })
	done := make(chan struct{})
	go func() {
		ticker := time.NewTicker(watchEvery)
		defer ticker.Stop()
		for {
			select {
			case <-done:
				return
			case <-ticker.C:
				if held, ok := resident(pid); ok && held > l.RSS {
					kill(Memory)
				}
			}
		}
	}()

	output, readErr := io.ReadAll(io.LimitReader(stdout, l.Output+1))
	if int64(len(output)) > l.Output {
		kill(Memory)
	}
	waitErr := cmd.Wait()
	timer.Stop()
	close(done)

	if reason := killed.Load(); reason != nil {
		return nil, &Error{*reason}
	}
	if waitErr == nil && readErr == nil {
		return output, nil
	}
	state := cmd.ProcessState
	status, ok := state.Sys().(syscall.WaitStatus)
	if !ok {
		logs.Error(r.name+".child_failed", waitErr)
		return nil, &Error{Failed}
	}
	if status.Signaled() {
		switch sig := status.Signal(); sig {
		case syscall.SIGXCPU:
			return nil, &Error{Timeout}
		case syscall.SIGKILL:
			// The CPU limit, the child's own watch over its memory or the kernel's out-of-memory killer.
			// What is counted for a process at its end can be a little less than what the kernel held against its limit.
			if state.UserTime()+state.SystemTime() >= time.Duration(cpuSeconds)*time.Second*9/10 {
				return nil, &Error{Timeout}
			}
			return nil, &Error{Memory}
		case syscall.SIGABRT, syscall.SIGSEGV, syscall.SIGBUS, syscall.SIGTRAP, syscall.SIGILL:
			logs.Warn(r.name+".child_crashed", "signal", sig.String())
			return nil, &Error{Memory}
		}
	}
	switch status.ExitStatus() {
	case exitTimeout:
		return nil, &Error{Timeout}
	case exitRuntime:
		logs.Warn(r.name+".child_crashed", "exitCode", exitRuntime)
		return nil, &Error{Memory}
	case exitLimits:
		logs.Warn(r.name + ".limits_failed")
		return nil, &Error{Busy}
	}
	logs.Warn(r.name+".child_failed", "exitCode", status.ExitStatus())
	return nil, &Error{Failed}
}
