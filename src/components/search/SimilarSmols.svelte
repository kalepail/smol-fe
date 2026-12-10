<script lang="ts">
  import { onMount } from 'svelte';
  import { player, playSmolQueue, setTrackLiked, startRadio } from '../../stores/audio.svelte';
  import SmolCard from '../smol/SmolCard.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import type { SearchResult, Smol } from '../../types/domain';
  import { toTrack } from '../../utils/track';
  import { searchSimilarSmols } from '../../services/api/search';
  import { fetchLikedSmols } from '../../services/api/smols';
  import { ApiError } from '../../services/api/fetch';
  import { toggleDraftTrack } from '../../stores/mixtape.svelte';
  import { userState } from '../../stores/user.svelte';

  interface Props {
    id: string;
    seedSmol?: Smol | null;
  }

  let { id, seedSmol = null }: Props = $props();

  const seedTrack = $derived(seedSmol ? toTrack(seedSmol) : null);
  const isSeedRadioActive = $derived(Boolean(id && player.mode === 'radio' && player.radio?.seed.id === id));

  let results = $state<SearchResult[]>([]);
  let loading = $state(false);
  let loaded = $state(false);
  let indexing = $state(false);
  let error = $state<string | null>(null);

  function addToMixtape(smol: SearchResult) {
    toggleDraftTrack({ ...smol, Public: smol.Public === 0 ? 0 : 1 });
  }

  function handleLikeChanged(smol: SearchResult, liked: boolean) {
    const foundSmol = results.find((item) => item.Id === smol.Id);
    if (foundSmol) {
      foundSmol.Liked = liked;
    }
    setTrackLiked(smol.Id, liked);
  }

  onMount(() => {
    const handleExternalLike = (event: Event) => {
      const detail = (event as CustomEvent<{ smolId: string; liked: boolean }>).detail;
      if (!detail) return;
      const foundSmol = results.find((item) => item.Id === detail.smolId);
      if (foundSmol && foundSmol.Liked !== detail.liked) {
        foundSmol.Liked = detail.liked;
      }
    };
    const handleUsernameChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ address: string; username: string | null }>).detail;
      if (!detail?.address) return;
      for (const item of results) {
        if (item.Address === detail.address) {
          item.Username = detail.username;
          if (item.Creator) item.Creator = undefined;
        }
      }
    };
    window.addEventListener('smol:like-changed', handleExternalLike);
    window.addEventListener('smol:username-changed', handleUsernameChanged);
    return () => {
      window.removeEventListener('smol:like-changed', handleExternalLike);
      window.removeEventListener('smol:username-changed', handleUsernameChanged);
    };
  });

  async function loadSimilar(currentId: string, signal: AbortSignal) {
    if (!currentId) return;

    loading = true;
    indexing = false;
    error = null;

    try {
      const [response, likedIds] = await Promise.all([
        searchSimilarSmols({ id: currentId, limit: 6, signal }),
        userState.contractId ? fetchLikedSmols(signal).catch(() => [] as string[]) : Promise.resolve([]),
      ]);

      if (signal.aborted || currentId !== id) return;

      const likedIdSet = new Set(likedIds);
      results = (response.results ?? []).map((smol) => ({
        ...smol,
        Liked: likedIdSet.has(smol.Id),
      }));
      loaded = true;
    } catch (err) {
      if (signal.aborted || currentId !== id) return;
      if (err instanceof ApiError && err.status === 409) {
        indexing = true;
      } else {
        error = err instanceof Error ? err.message : 'Could not load similar songs.';
      }
      results = [];
      loaded = true;
    } finally {
      if (!signal.aborted && currentId === id) {
        loading = false;
      }
    }
  }

  $effect(() => {
    const currentId = id;
    const controller = new AbortController();
    results = [];
    loading = false;
    loaded = false;
    indexing = false;
    error = null;
    if (currentId) {
      void loadSimilar(currentId, controller.signal);
    }
    return () => controller.abort();
  });

  const visible = $derived(loading || indexing || results.length > 0);
</script>

{#if visible}
  <section class="app-container border-t border-line py-8">
    <div class="mb-4 flex items-center justify-between gap-3">
      <h2 class="text-xl font-semibold text-ink-1">More like this</h2>
      {#if seedTrack}
        <Button
          variant="ghost"
          size="sm"
          disabled={!player.ready}
          onclick={() => startRadio(seedTrack)}
          class="min-h-11 shrink-0 rounded-full px-3 text-ink-2 hover:text-ink-1"
        >
          <Icon name="radio" size={16} />
          <span>{isSeedRadioActive ? 'Radio active' : 'Start radio'}</span>
        </Button>
      {/if}
    </div>

    {#if loading}
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-6" aria-hidden="true">
        {#each Array.from({ length: 6 }) as _, index (index)}
          <div class="flex flex-col gap-2">
            <div class="aspect-square w-full animate-pulse rounded-[var(--radius-media)] bg-surface-1"></div>
            <div class="h-4 w-4/5 animate-pulse rounded bg-surface-1"></div>
            <div class="h-3 w-1/2 animate-pulse rounded bg-surface-1"></div>
          </div>
        {/each}
      </div>
    {:else if indexing}
      <p class="rounded-[var(--radius-control)] bg-surface-1 px-4 py-3 text-sm text-ink-2 ring-1 ring-inset ring-line">
        Similar songs will appear here once they’re ready.
      </p>
    {:else if results.length > 0}
      <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-6">
        {#each results as smol (smol.Id)}
          <SmolCard
            {smol}
            onPlay={() => playSmolQueue(results, smol)}
            onLikeChanged={(liked) => handleLikeChanged(smol, liked)}
            onAddToMixtape={() => addToMixtape(smol)}
          />
        {/each}
      </div>
    {/if}
  </section>
{/if}
