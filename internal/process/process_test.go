package process

import (
	"errors"
	"io"
	"os"
	"testing"
	"time"
)

var sink [][]byte

func init() {
	Register("echo", func(in io.Reader, out io.Writer, args []string) error {
		_, err := io.Copy(out, in)
		if len(args) > 0 {
			io.WriteString(out, args[0])
		}
		return err
	})
	Register("sleep", func(io.Reader, io.Writer, []string) error {
		time.Sleep(time.Minute)
		return nil
	})
	Register("spin", func(io.Reader, io.Writer, []string) error {
		for {
		}
	})
	Register("hoard", func(io.Reader, io.Writer, []string) error {
		for {
			b := make([]byte, 1<<20)
			for i := 0; i < len(b); i += 4096 {
				b[i] = 1
			}
			sink = append(sink, b)
		}
	})
	Register("fail", func(io.Reader, io.Writer, []string) error { return errors.New("no") })
	Register("panic", func(io.Reader, io.Writer, []string) error { panic("no") })
}

func TestMain(m *testing.M) {
	Main()
	os.Exit(m.Run())
}

func TestRun(t *testing.T) {
	limits := Limits{Timeout: 5 * time.Second, CPU: 10 * time.Second, RSS: 200 << 20, Data: 1 << 30, Output: 1 << 20}
	short := limits
	short.Timeout = 300 * time.Millisecond
	busyCPU := limits
	busyCPU.CPU = time.Second

	out, err := NewRunner("echo", limits, 1, 1).Run(t.Context(), []byte("in "), "arg")
	if err != nil || string(out) != "in arg" {
		t.Fatalf("echo: %q %v", out, err)
	}
	small := limits
	small.Output = 10
	for _, c := range []struct {
		name, job string
		limits    Limits
		input     []byte
		want      string
	}{
		{"wall time", "sleep", short, nil, Timeout},
		{"cpu time", "spin", busyCPU, nil, Timeout},
		{"memory", "hoard", limits, nil, Memory},
		{"output", "echo", small, make([]byte, 100), Memory},
		{"error", "fail", limits, nil, Failed},
		{"panic", "panic", limits, nil, Failed},
		{"unknown job", "nothing", limits, nil, Failed},
	} {
		_, err := NewRunner(c.job, c.limits, 1, 0).Run(t.Context(), c.input)
		var ended *Error
		if !errors.As(err, &ended) || ended.Failure != c.want {
			t.Errorf("%s: got %v, want %s", c.name, err, c.want)
		}
	}
}

func TestQueueFull(t *testing.T) {
	r := NewRunner("sleep", Limits{Timeout: time.Second, CPU: time.Second, RSS: 1 << 30, Data: 2 << 30, Output: 1}, 1, 0)
	done := make(chan struct{})
	go func() {
		defer close(done)
		r.Run(t.Context(), nil)
	}()
	for len(r.slots) == 0 {
		time.Sleep(time.Millisecond)
	}
	_, err := r.Run(t.Context(), nil)
	var ended *Error
	if !errors.As(err, &ended) || ended.Failure != Busy {
		t.Fatalf("got %v", err)
	}
	<-done
}
