<script lang="ts">
  import { page } from "$app/state";
  import { resolve } from "$app/paths";
  import BellIcon from "@lucide/svelte/icons/bell";
  import CalendarDaysIcon from "@lucide/svelte/icons/calendar-days";
  import ChevronDownIcon from "@lucide/svelte/icons/chevron-down";
  import HouseIcon from "@lucide/svelte/icons/house";
  import KeyRoundIcon from "@lucide/svelte/icons/key-round";
  import LibraryIcon from "@lucide/svelte/icons/library";
  import LinkIcon from "@lucide/svelte/icons/link-2";
  import PlugIcon from "@lucide/svelte/icons/plug";
  import SmartphoneIcon from "@lucide/svelte/icons/smartphone";
  import TagsIcon from "@lucide/svelte/icons/tags";
  import UserRoundIcon from "@lucide/svelte/icons/user-round";
  import PageHeader from "#lib/components/app/page-header.svelte";
  import { Button } from "#lib/components/ui/button/index.js";
  import * as DropdownMenu from "#lib/components/ui/dropdown-menu/index.js";
  import * as Tabs from "#lib/components/ui/tabs/index.js";
  import { m } from "#lib/paraglide/messages.js";
  import { cn } from "#lib/utils.ts";

  let { children } = $props();

  const tabs = [
    {
      href: "/settings/account",
      label: () => m.settings_tab_account(),
      icon: UserRoundIcon,
    },
    {
      href: "/settings/notifications",
      label: () => m.settings_tab_notifications(),
      icon: BellIcon,
    },
    {
      href: "/settings/household",
      label: () => m.settings_tab_household(),
      icon: HouseIcon,
    },
    {
      href: "/settings/cost-books",
      label: () => m.settings_tab_cost_books(),
      icon: LibraryIcon,
    },
    {
      href: "/settings/cost-tags",
      label: () => m.settings_tab_cost_tags(),
      icon: TagsIcon,
    },
    {
      href: "/settings/integrations",
      label: () => m.settings_tab_integrations(),
      icon: PlugIcon,
    },
    {
      href: "/settings/calendar",
      label: () => m.settings_tab_calendar(),
      icon: CalendarDaysIcon,
    },
    {
      href: "/settings/guest-links",
      label: () => m.settings_tab_guest_links(),
      icon: LinkIcon,
    },
    {
      href: "/settings/tokens",
      label: () => m.settings_tab_tokens(),
      icon: KeyRoundIcon,
    },
    {
      href: "/settings/devices",
      label: () => m.settings_tab_devices(),
      icon: SmartphoneIcon,
    },
  ] as const;

  const current = $derived(
    tabs.find((tab) => page.url.pathname.startsWith(tab.href)),
  );
  const active = $derived(current?.href);

  let list = $state<HTMLElement | null>(null);
  let fade = $state<"none" | "start" | "end" | "both">("none");

  function measure() {
    if (!list) return;
    const start = list.scrollLeft > 1;
    const end = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
    fade = start ? (end ? "both" : "start") : end ? "end" : "none";
  }

  $effect(() => {
    if (!list) return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  });

  $effect(() => {
    if (!list || !active) return;
    const selected = list.querySelector<HTMLElement>('[aria-current="page"]');
    if (!selected) return;
    const box = list.getBoundingClientRect();
    const tab = selected.getBoundingClientRect();
    list.scrollLeft += tab.left - box.left - (box.width - tab.width) / 2;
    measure();
  });
</script>

<div class="flex flex-col gap-6">
  <PageHeader
    title={m.settings_title()}
    description={m.settings_description()}
  />
  <nav aria-label={m.settings_tabs_label()} class="md:hidden">
    <DropdownMenu.Root>
      <DropdownMenu.Trigger>
        {#snippet child({ props })}
          <Button
            {...props}
            variant="outline"
            size="lg"
            class="w-full justify-start"
          >
            {#if current}
              <current.icon class="text-muted-foreground" />
              {current.label()}
            {:else}
              {m.settings_tabs_label()}
            {/if}
            <ChevronDownIcon class="text-muted-foreground ms-auto" />
          </Button>
        {/snippet}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align="start"
        class="w-(--bits-dropdown-menu-anchor-width)"
      >
        {#each tabs as tab (tab.href)}
          <DropdownMenu.Item
            class={cn(
              "min-h-11",
              active === tab.href && "bg-accent font-medium",
            )}
          >
            {#snippet child({ props })}
              <a
                href={resolve(tab.href.slice(1))}
                aria-current={active === tab.href ? "page" : undefined}
                {...props}
              >
                <tab.icon />
                {tab.label()}
              </a>
            {/snippet}
          </DropdownMenu.Item>
        {/each}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  </nav>
  <Tabs.Root value={active} class="gap-6">
    <Tabs.List
      bind:ref={list}
      aria-label={m.settings_tabs_label()}
      data-fade={fade}
      onscroll={measure}
      class="h-auto w-full [scrollbar-width:none] justify-start overflow-x-auto data-[fade=both]:[mask-image:linear-gradient(to_right,transparent,#000_1.5rem,#000_calc(100%-1.5rem),transparent)] data-[fade=end]:[mask-image:linear-gradient(to_left,transparent,#000_1.5rem)] data-[fade=start]:[mask-image:linear-gradient(to_right,transparent,#000_1.5rem)] max-md:hidden sm:w-fit sm:max-w-full [&::-webkit-scrollbar]:hidden"
    >
      {#each tabs as tab (tab.href)}
        <Tabs.Trigger value={tab.href} class="flex-none px-2.5 py-1.5">
          {#snippet child({ props })}
            <a
              href={resolve(tab.href.slice(1))}
              aria-current={active === tab.href ? "page" : undefined}
              {...props}
            >
              <tab.icon />
              {tab.label()}
            </a>
          {/snippet}
        </Tabs.Trigger>
      {/each}
    </Tabs.List>
    {@render children()}
  </Tabs.Root>
</div>
