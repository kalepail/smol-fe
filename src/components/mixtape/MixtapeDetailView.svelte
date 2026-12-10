<script lang="ts">
  import { onMount, untrack } from 'svelte';
  import type { MixtapeDetail } from '../../services/api/mixtapes';
  import type { Smol } from '../../types/domain';
  import MixtapeHeader from './MixtapeHeader.svelte';
  import MixtapeTracklist from './MixtapeTracklist.svelte';
  import MixtapeCollectCard from './MixtapeCollectCard.svelte';
  import MixtapeCollectSheet from './MixtapeCollectSheet.svelte';
  import Skeleton from '../ui/Skeleton.svelte';
  import StateFeedback from '../ui/StateFeedback.svelte';
  import { next, player, playQueue, previous, setTrackLiked, toggle } from '../../stores/audio.svelte';
  import { toTrack, trackKey } from '../../utils/track';
  import { userState } from '../../stores/user.svelte';
  import { claimKaleBalanceLoad, registerKalePageOwner } from '../../stores/balance.svelte';
  import { createCollectController } from '../../stores/mixtapeCollect.svelte';
  import { fetchMixtapeDetail } from '../../services/api/mixtapes';
  import { fetchLikedSmols } from '../../services/api/smols';
  import { logger } from '../../utils/logger';
  import { createLatestGate } from '../../utils/latestRequest';
  // Creator (owner-management) surface — Report 24. Mounted ONLY through the
  // header's ownerBanner / ownerChip / ownerActions slots; collectSlot (t488's
  // collector system) is untouched.
  import { navigate } from 'astro:transitions/client';
  import type { MergeSource } from './MixtapeMergeSheet.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import '../ui/ownerIcons';
  import { toast } from '../../stores/toast.svelte';
  import { findOwnedMixtape, loadMyMixtapes, mixtapeChangeSignal, myMixtapesState } from '../../stores/myMixtapes.svelte';
  // Owner kit (callout, menu, merge sheet, lifecycle actions) is a dynamic import: creators only.
  type OwnerKit = typeof import('./ownerKit');
  let ownerKit = $state<OwnerKit | null>(null);
  let ownerKitPromise: Promise<OwnerKit> | null = null;
  function loadOwnerKit(): Promise<OwnerKit> {
    ownerKitPromise ??= import('./ownerKit').then((mod) => (ownerKit = mod));
    return ownerKitPromise;
  }

  interface Props {
    id: string;
    initialData?: MixtapeDetail | null;
    initialNotFound?: boolean;
    /** SSR verified (authenticated GET /mixtapes/mine) that the viewer owns `initialData`. */
    verifiedOwner?: boolean;
  }

  let { id, initialData = null, initialNotFound = false, verifiedOwner = false }: Props = $props();

  let mixtape = $state<MixtapeDetail | null>(null);
  let loading = $state(true);
  let error = $state<string | null>(null);
  let mixtapeTracks = $state<Smol[]>([]);
  /**
   * The detail the collector reads chain state for. Set as soon as the detail
   * resolves on a first load (GET /likes only decorates the tracklist, so a
   * slow /likes never delays the snapshot or the header's KALE balance); on
   * later reloads it moves together with `mixtape`.
   */
  let chainDetail = $state<MixtapeDetail | null>(null);

  // Collector state (Report 30). Chain reads are dynamic imports inside the
  // controller, so this route's static closure stays free of the Stellar SDK.
  const collect = createCollectController({
    getMixtapeId: () => id,
    getMixtapeTitle: () => mixtape?.title ?? chainDetail?.title ?? 'this mixtape',
    isReady: () => Boolean(chainDetail && chainDetail.id === id),
    getTracks: () =>
      (chainDetail?.tracks ?? []).map((track) => ({
        id: track.Id,
        title: track.Title || 'Untitled track',
        address: track.Address,
        mintToken: track.Mint_Token ?? null,
        mintAmm: track.Mint_Amm ?? null,
      })),
  });

  // The collector's snapshot reads this wallet's KALE key in its one batched
  // call. This island owns the route's KALE load: it registers as the page
  // owner and claims the load NOW, synchronously on mount (the header holds on
  // its behalf until then), so the shell's auto-load waits for the snapshot
  // instead of splitting it into a separate 1-key read. The claim is held until
  // the collector has read (value or error), the page can't read (not found /
  // failed), the wallet changes, or the view unmounts; never released on a
  // timer while the snapshot is still pending.
  let kaleClaim: { wallet: string; release: () => void } | null = null;
  /** The wallet this view already claimed for (never re-claims after settling). */
  let kaleClaimedFor: string | null = null;
  function releaseKaleClaim() {
    if (!kaleClaim) return;
    kaleClaim.release();
    kaleClaim = null;
  }
  function claimKale(wallet: string) {
    kaleClaimedFor = wallet;
    kaleClaim = { wallet, release: claimKaleBalanceLoad(wallet) };
  }
  let unregisterKaleOwner: (() => void) | null = null;
  if (typeof window !== 'undefined') {
    unregisterKaleOwner = registerKalePageOwner();
    if (userState.contractId) claimKale(userState.contractId);
  }

  const ownsQueue = $derived(player.queueId === id);
  const isPlaying = $derived(ownsQueue && (player.status === 'playing' || player.status === 'loading'));
  const playableCount = $derived(mixtapeTracks.filter((track) => Boolean(track.Song_1)).length);
  const canPlay = $derived(player.ready && playableCount > 0);

  function startMixtape(index?: number) {
    const tracks = mixtapeTracks.map((track) => toTrack(track)).filter((track) => track !== null);
    const song = index === undefined ? undefined : mixtapeTracks[index];
    if (index !== undefined && !song?.Song_1) return;
    const key = song?.Song_1 ? trackKey(song.Id, song.Song_1) : null;
    if (ownsQueue && key && player.track?.key === key) {
      toggle();
      return;
    }
    const start = key ? tracks.findIndex((track) => track.key === key) : 0;
    playQueue(tracks, start, { id, album: mixtape?.title, wrap: true });
  }

  /** C-08: Play ⇄ Pause, never a danger "Stop Playing". */
  function togglePlayback() {
    if (ownsQueue && player.track) {
      toggle();
      return;
    }
    startMixtape();
  }

  function shuffleMixtape() {
    const tracks = mixtapeTracks.map((track) => toTrack(track)).filter((track) => track !== null);
    if (tracks.length === 0) return;
    for (let i = tracks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
    }
    playQueue(tracks, 0, { id, album: mixtape?.title, wrap: true });
  }

  function handleKeyboard(event: KeyboardEvent) {
    if (!ownsQueue || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, select, button, a, [contenteditable], dialog[open]')) return;

    switch (event.key) {
      case ' ':
        event.preventDefault();
        toggle();
        break;
      case 'ArrowRight':
        event.preventDefault();
        next();
        break;
      case 'ArrowLeft':
        event.preventDefault();
        previous();
        break;
    }
  }

  let lastFetchedMixtapeId = $state<string | null>(null);

  async function loadDetail(mixtapeId: string, fresh: boolean, quiet = false): Promise<MixtapeDetail | null> {
    const result = await fetchMixtapeDetail(mixtapeId, { fresh });
    // A quiet refresh (after an owner action) never navigates: the action that merged
    // or deleted this mixtape already decides where the owner goes next.
    if (result.kind === 'merged' && !quiet) {
      // Merged mixtapes keep their link: follow it to the mixtape that now holds the songs.
      void navigate(`/mixtapes/${encodeURIComponent(result.mergedInto)}?merged=1`, { history: 'replace' });
      return null;
    }
    return result.kind === 'found' ? result.detail : null;
  }

  // Strictly monotonic detail reads (25d pass 2 P2-3): an older (e.g. pre-Undo) response can
  // never overwrite a newer one, whatever order they resolve in.
  const detailReads = createLatestGate();

  /**
   * 25d pass 2 P1-6: while a changed track set's fresh ownership read is pending, the collector
   * card would still show the OLD snapshot's costed CTA ("Mint all 2 · …") for the NEW songs.
   * The card is swapped for a same-height "Refreshing holdings…" placeholder until it settles.
   */
  let ownershipRefreshing = $state(false);
  let collectBox = $state<HTMLDivElement | null>(null);
  let collectHeight = $state(0);

  async function fetchMixtapeData(mixtapeId: string, seed: MixtapeDetail | null, options: { quiet?: boolean; fresh?: boolean } = {}) {
    const run = detailReads.begin();
    if (!options.quiet) loading = true;
    error = null;

    try {
      const detailPromise = seed ?? loadDetail(mixtapeId, options.fresh === true, options.quiet === true);
      const likedTrackIdsPromise = userState.contractId
        ? fetchLikedSmols().catch(() => [] as string[])
        : Promise.resolve([]);
      // The collector starts as soon as the detail is known: never behind /likes.
      void Promise.resolve(detailPromise).then(
        (detail) => {
          if (!detail || !detailReads.isCurrent(run)) return;
          if (!chainDetail || chainDetail.id !== detail.id || !mixtape || mixtape.id !== detail.id) chainDetail = detail;
        },
        () => undefined
      );
      const [mixtapeData, likedTrackIds] = await Promise.all([
        detailPromise,
        likedTrackIdsPromise,
      ]);
      if (!detailReads.isCurrent(run)) return; // superseded by a newer read

      if (!mixtapeData) {
        if (options.quiet) return;
        mixtape = null;
        chainDetail = null;
        return;
      }

      const previous = mixtape && mixtape.id === mixtapeData.id ? mixtape.tracks.map((track) => track.Id).join(',') : null;
      const next = mixtapeData.tracks.map((track) => track.Id).join(',');
      const trackSetChanged = previous !== null && previous !== next && Boolean(userState.contractId);
      if (trackSetChanged) {
        // Gate the card BEFORE the new track set renders (same flush).
        collectHeight = collectBox?.offsetHeight ?? collectHeight;
        ownershipRefreshing = true;
      }
      mixtape = mixtapeData;
      chainDetail = mixtapeData;
      // 25d P1-1: the collector's snapshot is stale for the new songs; read ownership afresh.
      if (trackSetChanged) startOwnershipRefresh();
      const likedTrackIdSet = new Set(likedTrackIds);

      mixtapeTracks = mixtapeData.tracks.map((track) => ({
        Id: track.Id,
        Title: track.Title,
        Address: track.Address,
        Username: track.Username ?? null,
        Song_1: track.Song_1,
        Mint_Token: track.Mint_Token,
        Mint_Amm: track.Mint_Amm,
        Public: track.Public,
        Liked: likedTrackIdSet.has(track.Id),
        lyrics: track.Tags?.length ? { style: track.Tags } : undefined,
      }));
    } catch (err) {
      if (!detailReads.isCurrent(run)) return;
      if (options.quiet) {
        logger.warn('mixtape', 'Quiet refresh failed; keeping the current view', err);
        return;
      }
      error = err instanceof Error ? err.message : 'Could not load this mixtape.';
      logger.error('mixtape', 'Failed to fetch mixtape data:', err);
    } finally {
      if (detailReads.isCurrent(run)) loading = false;
    }
  }

  $effect(() => {
    if (id && id !== lastFetchedMixtapeId) {
      const mixtapeId = id;
      const isInitialMount = lastFetchedMixtapeId === null;
      const seed = initialData?.id === mixtapeId ? initialData : null;
      lastFetchedMixtapeId = mixtapeId;
      if (isInitialMount && initialNotFound && !seed) {
        mixtape = null;
        loading = false;
        error = null;
        return;
      }
      untrack(() => void fetchMixtapeData(mixtapeId, seed));
    }
  });

  $effect(() => {
    const wallet = userState.contractId;
    const settled = collect.hydrated || Boolean(error) || (!loading && !mixtape && !chainDetail);
    untrack(() => {
      if (kaleClaim && wallet !== kaleClaim.wallet) releaseKaleClaim();
      if (!wallet) kaleClaimedFor = null;
      // Signed in (or switched) on this page: own the new wallet's load too.
      else if (kaleClaimedFor !== wallet && !settled) claimKale(wallet);
      if (kaleClaim && settled) releaseKaleClaim();
    });
  });
  $effect(() => () => {
    releaseKaleClaim();
    unregisterKaleOwner?.();
  });

  // ---------------------------------------------------------------------------
  // Owner surface (creator only)
  // ---------------------------------------------------------------------------

  // 25d pass 3 P2-3: the cookie's contract id is UNVERIFIED (an expired session still decodes).
  // It only decides whether to ask; owner controls need verified ownership: the SSR /mine check
  // for the initial mixtape, or the authenticated owner list (GET /mixtapes/mine) listing it.
  const cookieOwner = $derived(Boolean(mixtape && userState.contractId && userState.contractId === mixtape.creator));
  const listedInMine = $derived(
    Boolean(
      mixtape &&
        myMixtapesState.status === 'ready' &&
        myMixtapesState.owner === userState.contractId &&
        myMixtapesState.items.some((item) => item.id === mixtape?.id)
    )
  );
  // A later definitive /mine 401 revokes the SSR verification too (25d pass 4 P2-2).
  const ssrVerified = $derived(
    Boolean(verifiedOwner && initialData && mixtape && mixtape.id === initialData.id) && !myMixtapesState.authFailed
  );
  const isOwner = $derived(cookieOwner && (ssrVerified || listedInMine));
  const isHidden = $derived(mixtape?.visibility === 'owner');
  const ownerList = $derived(
    isOwner && myMixtapesState.status === 'ready' && myMixtapesState.owner === userState.contractId ? myMixtapesState.items : []
  );
  const relatedOwned = $derived(isOwner ? findOwnedMixtape(mixtape?.relatedMixtapeId) ?? null : null);
  const otherOwned = $derived(ownerList.filter((item) => item.id !== mixtape?.id));

  let mergeSource = $state<MergeSource | null>(null);
  let mergeTargetId = $state<string | null>(null);

  $effect(() => {
    if (cookieOwner) void loadMyMixtapes();
  });
  $effect(() => {
    if (isOwner) void loadOwnerKit();
  });

  // Refresh after ANY owner write (25d P2-5): editing, deleting or merging a SIBLING can change
  // this mixtape's listing / callout too, not only writes to this id.
  let seenChangeVersion = mixtapeChangeSignal.version;
  $effect(() => {
    const version = mixtapeChangeSignal.version;
    if (version === seenChangeVersion) return;
    seenChangeVersion = version;
    if (mixtapeChangeSignal.ids.includes(id) || isOwner) {
      untrack(() => void fetchMixtapeData(id, null, { quiet: true, fresh: true }));
    }
  });

  // 25d P1-1: when an owner save changes THIS mixtape's track set, the collector's ownership
  // snapshot (keyed by wallet + mixtape, read once) is stale for the new songs. We ask the
  // collector for a fresh read through its public refresh(); its own files stay untouched.
  /**
   * 25d pass 3 P1-4: the placeholder is tied to the OUTSTANDING ownership read. Each start bumps
   * a monotonic token; only that refresh's own completion — and only if it is still the newest —
   * clears the flag. Nothing else (e.g. a title-only detail refresh with the same songs) can.
   */
  let ownershipRefreshToken = 0;
  function startOwnershipRefresh() {
    const token = ++ownershipRefreshToken;
    ownershipRefreshing = true;
    void collect
      .refresh()
      .catch(() => undefined)
      .finally(() => {
        if (token === ownershipRefreshToken) ownershipRefreshing = false;
      });
  }

  // SSR rendered a static copy of the owner callout (Report 24 §5.3); hand off to the live one.
  // Removed once the live owner state is known (the shell syncs `userState` from the same cookie),
  // with a short fallback so a stale copy can never linger.
  function dropSsrCallout() {
    for (const el of document.querySelectorAll('[data-ssr-owner-callout]')) el.remove();
  }
  $effect(() => {
    if (loading || !mixtape) return;
    if (userState.contractId) {
      if (isOwner && !ownerKit) return; // live callout not renderable yet
      dropSsrCallout();
      return;
    }
    const timer = setTimeout(dropSsrCallout, 2000);
    return () => clearTimeout(timer);
  });

  // `?merged=1` arrives from the SSR 307 / client redirect of a merged mixtape link.
  $effect(() => {
    if (typeof window === 'undefined' || !mixtape) return;
    const url = new URL(window.location.href);
    if (url.searchParams.get('merged') !== '1') return;
    url.searchParams.delete('merged');
    history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`);
    untrack(() =>
      toast.info(`That mixtape was merged into "${mixtape?.title ?? 'this one'}", so we opened it here.`, { tag: 'mixtape-lifecycle' })
    );
  });

  function ownerEdit(view: 'builder' | 'picker' = 'builder') {
    if (!mixtape) return;
    const mixtapeId = mixtape.id;
    void loadOwnerKit().then((kit) => kit.openMixtapeEditor(mixtapeId, { view }));
  }

  function ownerMerge(targetId: string | null) {
    if (!mixtape) return;
    mergeTargetId = targetId;
    mergeSource = {
      id: mixtape.id,
      title: mixtape.title,
      trackIds: mixtape.tracks.map((track) => track.Id),
      coverUrls: mixtape.coverUrls,
      storedTrackCount: mixtape.storedTrackCount,
    };
  }

  function ownerDelete() {
    if (!mixtape) return;
    const target = { id: mixtape.id, title: mixtape.title, hiddenReason: mixtape.hiddenReason ?? null };
    void loadOwnerKit().then((kit) => kit.deleteMixtapeWithUndo(target, { navigateTo: '/mixtapes?view=yours' }));
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href.split('?')[0]);
      toast.success('Link copied.', { tag: 'mixtape-lifecycle' });
    } catch {
      toast.error('Couldn’t copy the link.', { tag: 'mixtape-lifecycle' });
    }
  }

  function handleLikeChanged(index: number, liked: boolean) {
    const track = mixtapeTracks[index];
    if (!track) return;
    track.Liked = liked;
    setTrackLiked(track.Id, liked);
  }

  onMount(() => {
    const handleExternalLike = (event: Event) => {
      const detail = (event as CustomEvent<{ smolId: string; liked: boolean }>).detail;
      if (!detail) return;
      for (const track of mixtapeTracks) {
        if (track.Id === detail.smolId && track.Liked !== detail.liked) {
          track.Liked = detail.liked;
        }
      }
    };
    const handleUsernameChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ address: string; username: string | null }>).detail;
      if (!detail?.address) return;
      if (mixtape) {
        const nextTracks = mixtape.tracks.map((track) =>
          track.Address === detail.address ? { ...track, Username: detail.username } : track
        );
        if (mixtape.creator === detail.address || nextTracks.some((t, i) => t !== mixtape!.tracks[i])) {
          mixtape = {
            ...mixtape,
            creatorName: mixtape.creator === detail.address ? detail.username : mixtape.creatorName,
            tracks: nextTracks,
          };
        }
      }
      for (const track of mixtapeTracks) {
        if (track.Address === detail.address) {
          track.Username = detail.username;
          if (track.Creator) track.Creator = undefined;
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
</script>

<svelte:window onkeydown={handleKeyboard} />

{#snippet ownerBanner()}
  {#if mixtape && ownerKit}
    <ownerKit.MixtapeOwnerCallout
      {mixtape}
      match={relatedOwned}
      onEdit={() => ownerEdit('builder')}
      onAddSongs={() => ownerEdit('picker')}
      onMerge={(targetId) => ownerMerge(targetId)}
      onDelete={ownerDelete}
    />
  {/if}
{/snippet}

{#snippet ownerChip()}
  {#if isHidden}
    <span
      class="inline-flex items-center gap-1 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-medium text-warning ring-1 ring-inset ring-warning/30"
      data-owner-status="hidden"
    >
      <Icon name="eye-off" size={12} />
      Hidden
    </span>
  {:else}
    <span
      class="inline-flex items-center gap-1 rounded-full bg-surface-2 px-2 py-0.5 text-xs font-medium text-ink-2 ring-1 ring-inset ring-line"
      title="Listed on the Mixtapes page. Anyone can find and play it."
      data-owner-status="listed"
    >
      <Icon name="globe" size={12} />
      Listed
    </span>
  {/if}
{/snippet}

{#snippet ownerActions()}
  {#if mixtape}
    <Button variant="secondary" class="rounded-full" onclick={() => ownerEdit('builder')}>
      <Icon name="pencil" size={16} />
      <span>Edit</span>
    </Button>
    {#if ownerKit}
    <ownerKit.MixtapeOwnerMenu
      label={`More actions for ${mixtape.title}`}
      align="right"
      items={[
        ...(otherOwned.length > 0
          ? [{ label: 'Merge into another mixtape', icon: 'merge' as const, onSelect: () => ownerMerge(mixtape?.relatedMixtapeId ?? null) }]
          : []),
        { label: 'Copy link', icon: 'copy' as const, onSelect: () => void copyLink() },
        { label: 'Delete mixtape', icon: 'trash' as const, tone: 'danger' as const, onSelect: ownerDelete },
      ]}
    />
    {:else}
      <!-- Same 44px footprint while the owner kit loads (no layout shift). -->
      <span class="inline-flex size-11" aria-hidden="true"></span>
    {/if}
  {/if}
{/snippet}

<section class="app-container py-6 sm:py-8">
  {#if loading}
    <Skeleton variant="hero" />
  {:else if error}
    <div class="py-12">
      <StateFeedback
        kind="error"
        title="Could not load mixtape"
        message={error}
        actionLabel="Try again"
        onAction={() => void fetchMixtapeData(id, null)}
      />
    </div>
  {:else if !mixtape}
    <div class="py-12">
      <StateFeedback
        kind="empty"
        icon="mixtapes"
        title="Mixtape not found"
        message="Double-check the link or browse published mixtapes."
        actionLabel="Browse mixtapes"
        actionHref="/mixtapes"
      />
    </div>
  {:else}
    <div class="space-y-8">
      <MixtapeHeader
        {mixtape}
        coverUrls={mixtape.coverUrls}
        playback={{ isPlaying, canPlay, onToggle: togglePlayback, onShuffle: playableCount > 1 ? shuffleMixtape : undefined }}
        ownerBanner={isOwner && isHidden ? ownerBanner : undefined}
        ownerChip={isOwner && mixtape.visibility ? ownerChip : undefined}
        ownerActions={isOwner ? ownerActions : undefined}
      >
        {#snippet collectSlot()}
          {#if ownershipRefreshing}
            <!-- Same footprint as the card; no costed action until the new track set's ownership is known. -->
            <section
              data-collect-refreshing
              aria-busy="true"
              aria-labelledby="collect-refreshing-title"
              style={collectHeight ? `min-height: ${collectHeight}px` : undefined}
              class="flex min-h-48 flex-col gap-3 rounded-[var(--radius-control)] bg-surface-1 p-4 ring-1 ring-inset ring-line"
            >
              <h2 id="collect-refreshing-title" aria-live="polite" class="text-sm font-semibold text-ink-1">Refreshing holdings…</h2>
              <p class="text-xs leading-relaxed text-ink-2">Checking what you own for this mixtape’s updated songs.</p>
              <div class="mt-auto h-11 w-full animate-pulse rounded-[var(--radius-control)] bg-surface-2" aria-hidden="true"></div>
            </section>
          {:else if collect.summary.total > 0}
            <div bind:this={collectBox}>
              <MixtapeCollectCard
                card={collect.card}
                page={collect.page}
                summary={collect.summary}
                states={collect.states}
                onAction={collect.onCardAction}
                onExplain={() => collect.openView('explain')}
              />
            </div>
          {/if}
        {/snippet}
      </MixtapeHeader>

      <MixtapeTracklist
        {mixtape}
        {mixtapeTracks}
        collectStates={collect.states}
        balances={collect.balances}
        signedIn={collect.signedIn}
        onTrackClick={startMixtape}
        onLikeChanged={handleLikeChanged}
      />
    </div>
  {/if}
</section>

{#if mixtape}
  <MixtapeCollectSheet controller={collect} mixtapeTitle={mixtape.title} />
{/if}

{#if isOwner && ownerKit}
  <ownerKit.MixtapeMergeSheet
    open={mergeSource !== null}
    source={mergeSource}
    candidates={ownerList}
    initialTargetId={mergeTargetId}
    navigateToTarget
    onClose={() => {
      mergeSource = null;
      mergeTargetId = null;
    }}
  />
{/if}
