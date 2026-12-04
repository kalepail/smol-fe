<script lang="ts">
  import SmolGrid from './smol/SmolGrid.svelte';
  import type { SmolListResponse } from '../types/api';

  interface Props {
    playlist?: string | null;
    endpoint?: string;
    heading?: string;
    initialData?: SmolListResponse | null;
    emptyTitle?: string;
    emptyDescription?: string;
    showShare?: boolean;
  }

  let {
    playlist = null,
    endpoint = '',
    heading,
    initialData = null,
    emptyTitle,
    emptyDescription,
    showShare = false,
  }: Props = $props();
</script>

<SmolGrid {playlist} {endpoint} {heading} {initialData} {emptyTitle} {emptyDescription} {showShare} />
