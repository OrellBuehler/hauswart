<script lang="ts">
  import LuggageIcon from "@lucide/svelte/icons/luggage";
  import EmptyState from "#lib/components/app/empty-state.svelte";
  import * as Card from "#lib/components/ui/card/index.js";
  import { m } from "#lib/paraglide/messages.js";
</script>

<!-- The accessories of a car (roof box, carrier). Nothing is stored yet: the card says what will be listed here. -->
<Card.Root>
  <Card.Header>
    <Card.Title>{m.garage_part_accessories()}</Card.Title>
  </Card.Header>
  <Card.Content>
    <EmptyState
      icon={LuggageIcon}
      title={m.garage_accessories_empty_title()}
      description={m.garage_accessories_empty_body()}
      class="py-8"
    />
  </Card.Content>
</Card.Root>
