<script lang="ts">
  import { onMount } from 'svelte';
  import { navigate } from 'astro:transitions/client';
  import { playSmolQueue, setTrackLiked } from '../../stores/audio.svelte';
  import SmolCard from '../smol/SmolCard.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import StateFeedback from '../ui/StateFeedback.svelte';
  import Icon from '../ui/Icon.svelte';
  import Button from '../ui/Button.svelte';
  import type { SearchResult } from '../../types/domain';
  import { searchSmols } from '../../services/api/search';
  import { fetchLikedSmols } from '../../services/api/smols';
  import { userState } from '../../stores/user.svelte';
  import { toggleDraftTrack } from '../../stores/mixtape.svelte';

  const RECENT_SEARCHES_KEY = 'smol:recent-searches';
  const MAX_RECENT_SEARCHES = 8;
  const VIBE_SUGGESTIONS = [
    'lofi',
    'synthwave',
    'chiptune',
    'jazz',
    'hip hop',
    'ambient',
    'punk',
    'sad piano',
    'country',
    '8-bit boss',
  ];

  let results = $state<SearchResult[]>([]);
  let loading = $state(false);
  let error = $state<string | null>(null);
  let query = $state('');
  let inputQuery = $state('');
  let recents = $state<string[]>([]);

  function loadRecents(): string[] {
    if (typeof window === 'undefined') return [];
    try {
      const raw = localStorage.getItem(RECENT_SEARCHES_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0).slice(0, MAX_RECENT_SEARCHES)
        : [];
    } catch {
      return [];
    }
  }

  function rememberRecent(term: string) {
    const trimmed = term.trim();
    if (!trimmed || typeof window === 'undefined') return;
    const next = [trimmed, ...recents.filter((item) => item.toLowerCase() !== trimmed.toLowerCase())].slice(
      0,
      MAX_RECENT_SEARCHES
    );
    recents = next;
    try {
      localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors in private browsing.
    }
  }

  function clearRecents() {
    recents = [];
    if (typeof window === 'undefined') return;
    try {
      localStorage.removeItem(RECENT_SEARCHES_KEY);
    } catch {
      // Ignore storage errors.
    }
  }

  function runQuickSearch(term: string) {
    const trimmed = term.trim();
    if (!trimmed) return;
    inputQuery = trimmed;
    rememberRecent(trimmed);
    void navigate(`/search?q=${encodeURIComponent(trimmed)}`);
  }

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

  function readQueryFromLocation(): string {
    if (typeof window === 'undefined') return '';
    const url = new URL(window.location.href);
    return (url.searchParams.get('q') ?? '').trim();
  }

  let activeController: AbortController | null = null;
  let fetchSeq = 0;

  async function loadResults() {
    const seq = ++fetchSeq;
    activeController?.abort();
    activeController = null;

    query = readQueryFromLocation();
    inputQuery = query;
    recents = loadRecents();

    if (!query) {
      results = [];
      error = null;
      loading = false;
      return;
    }

    rememberRecent(query);
    loading = true;
    error = null;

    const controller = new AbortController();
    activeController = controller;

    try {
      const [searchResponse, likedIds] = await Promise.all([
        searchSmols({ query, limit: 20, signal: controller.signal }),
        userState.contractId ? fetchLikedSmols(controller.signal).catch(() => [] as string[]) : Promise.resolve([]),
      ]);

      if (controller.signal.aborted || seq !== fetchSeq) return;

      const likedIdSet = new Set(likedIds);
      results = (searchResponse.results ?? []).map((smol) => ({
        ...smol,
        Liked: likedIdSet.has(smol.Id),
      }));
    } catch (err) {
      if (controller.signal.aborted || seq !== fetchSeq) return;
      error = err instanceof Error ? err.message : 'Could not load search results.';
      results = [];
    } finally {
      if (!controller.signal.aborted && seq === fetchSeq) {
        loading = false;
      }
    }
  }

  function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    const trimmed = inputQuery.trim();
    if (trimmed) rememberRecent(trimmed);
    const nextUrl = trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : '/search';
    void navigate(nextUrl);
  }

  onMount(() => {
    void loadResults();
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
      activeController?.abort();
      activeController = null;
      window.removeEventListener('smol:like-changed', handleExternalLike);
      window.removeEventListener('smol:username-changed', handleUsernameChanged);
    };
  });
</script>

<section class="app-container py-5 sm:py-6 space-y-6">
  <header class="space-y-4">
    <div>
      <h1 class="text-2xl sm:text-3xl font-semibold tracking-tight text-ink-1">Search</h1>
      {#if query}
        <p class="mt-1 text-sm text-ink-2">Results for “{query}”</p>
      {/if}
    </div>

    <form onsubmit={handleSubmit} class="flex max-w-xl gap-2">
      <label class="relative min-w-0 flex-1">
        <span class="sr-only">Search songs</span>
        <span class="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-ink-3">
          <Icon name="search" size={18} />
        </span>
        <input
          type="search"
          name="q"
          bind:value={inputQuery}
          placeholder="Search by mood, genre, title, or lyrics"
          class="input-ring min-h-11 w-full rounded-[var(--radius-control)] bg-surface-1 pl-10 pr-3.5 text-base text-ink-1 ring-1 ring-inset ring-line-strong placeholder:text-ink-3"
        />
      </label>
      <Button type="submit" variant="primary">Search</Button>
    </form>
  </header>

  {#if loading}
    <Skeleton variant="card" count={8} />
  {:else if error}
    <StateFeedback
      kind="error"
      title="Search failed"
      message={error}
      actionLabel="Try again"
      onAction={() => void loadResults()}
    />
  {:else if !query}
    <div class="max-w-xl space-y-6">
      <div class="space-y-3">
        <h2 class="text-base font-semibold text-ink-1">Try a vibe</h2>
        <div class="flex flex-wrap gap-2">
          {#each VIBE_SUGGESTIONS as vibe (vibe)}
            <button
              type="button"
              onclick={() => runQuickSearch(vibe)}
              class="focus-ring inline-flex min-h-11 items-center rounded-full bg-surface-1 px-4 text-sm font-medium text-ink-1 ring-1 ring-inset ring-line transition-colors hover:bg-surface-2"
            >
              {vibe}
            </button>
          {/each}
        </div>
      </div>

      {#if recents.length > 0}
        <div class="space-y-2">
          <div class="flex items-center justify-between gap-2">
            <h2 class="text-base font-semibold text-ink-1">Recent</h2>
            <button
              type="button"
              onclick={clearRecents}
              class="focus-ring inline-flex min-h-11 items-center rounded px-2 text-sm font-medium text-accent hover:underline"
            >
              Clear
            </button>
          </div>
          <ul class="divide-y divide-line rounded-[var(--radius-control)] bg-surface-1 ring-1 ring-inset ring-line">
            {#each recents as term (term)}
              <li>
                <button
                  type="button"
                  onclick={() => runQuickSearch(term)}
                  class="focus-ring flex min-h-12 w-full items-center gap-3 px-3.5 text-left text-sm text-ink-1 hover:bg-white/5"
                >
                  <Icon name="clock" size={16} class="shrink-0 text-ink-3" />
                  <span class="min-w-0 flex-1 truncate">{term}</span>
                  <Icon name="chevron-right" size={15} class="shrink-0 text-ink-3" />
                </button>
              </li>
            {/each}
          </ul>
        </div>
      {/if}
    </div>
  {:else if results.length === 0}
    <StateFeedback
      kind="empty"
      icon="search"
      title="No matching songs"
      message={`Nothing matched "${query}". Try a broader genre or mood.`}
      actionLabel="Clear search"
      onAction={() => {
        inputQuery = '';
        void navigate('/search');
      }}
    />
  {:else}
    <div class="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
      {#each results as smol (smol.Id)}
        <SmolCard
          {smol}
          onPlay={() => playSmolQueue(results, smol, { wrap: true })}
          onLikeChanged={(liked) => handleLikeChanged(smol, liked)}
          onAddToMixtape={() => addToMixtape(smol)}
        />
      {/each}
    </div>
  {/if}
</section>
