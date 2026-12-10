<script lang="ts">
  import { tick } from 'svelte';
  import { navigate } from 'astro:transitions/client';
  import {
    next,
    player,
    previous,
    seek,
    setTrackLiked,
    setUpNextOpen,
    setVolume,
    startRadio,
    stopRadio,
    toggle,
    toggleMute,
  } from '../../stores/audio.svelte';
  import { userState } from '../../stores/user.svelte';
  import { mixtapeTrackIds, toggleDraftTrack } from '../../stores/mixtape.svelte';
  import { toast } from '../../stores/toast.svelte';
  import { parseLyricBlocks } from '../../utils/lyrics';
  import { combineAbortSignals } from '../../utils/pollLoop';
  import Sheet from '../ui/Sheet.svelte';
  import CoverArt from '../ui/CoverArt.svelte';
  import Icon, { type IconName } from '../ui/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Button from '../ui/Button.svelte';
  import LikeButton from '../ui/LikeButton.svelte';
  import Loader from '../ui/Loader.svelte';
  import { formatTime } from '../../utils/time';

  interface Props {
    open: boolean;
    initialLyricsOpen?: boolean;
    onClose: () => void;
  }

  let { open, initialLyricsOpen = false, onClose }: Props = $props();

  let scrub = $state<{ key: string; seconds: number } | null>(null);
  let lyricsExpanded = $state(false);
  let lyricsText = $state<string | null>(null);
  let lyricsIsInstrumental = $state(false);
  let lyricsLoading = $state(false);
  let lyricsError = $state(false);
  let loadedLyricsSmolId = $state<string | null>(null);
  let lyricsRequest: AbortController | undefined;
  let lyricsCardEl = $state<HTMLDivElement | null>(null);

  const track = $derived(player.track);
  const lyricsSmolId = $derived(track?.smolId);
  const position = $derived(track && scrub?.key === track.key ? scrub.seconds : player.currentTime);
  const remaining = $derived(Math.max(0, player.duration - position));
  const loading = $derived(player.status === 'loading' || player.buffering);
  const playing = $derived(player.status === 'playing');
  const failed = $derived(player.status === 'error');
  const hasQueueNav = $derived(player.queue.length > 1);
  const isRadio = $derived(player.mode === 'radio' && Boolean(player.radio));
  const hasUpNext = $derived(isRadio || player.queue.length > 1);
  const isInMixtape = $derived(Boolean(track && mixtapeTrackIds.current.has(track.smolId)));
  const isPrivateTrack = $derived(track?.public === 0);
  const isCurrentSeedRadio = $derived(Boolean(track && isRadio && player.radio?.seed.id === track.smolId));
  const lyricBlocks = $derived(lyricsText ? parseLyricBlocks(lyricsText) : []);
  const mutedOrZero = $derived(player.muted || player.volume <= 0);
  const volumePercent = $derived(mutedOrZero ? 0 : Math.round(player.volume * 100));
  const volumeIcon = $derived<IconName>(
    mutedOrZero ? 'volume-mute' : player.volume < 0.5 ? 'volume-low' : 'volume-high'
  );

  $effect(() => {
    lyricsSmolId;
    lyricsExpanded = false;
    lyricsText = null;
    lyricsIsInstrumental = false;
    lyricsError = false;
    lyricsLoading = false;
    loadedLyricsSmolId = null;
    return () => lyricsRequest?.abort();
  });

  async function fetchLyricsForCurrentTrack() {
    if (!track) return;
    const smolId = track.smolId;
    lyricsRequest?.abort();
    const request = new AbortController();
    lyricsRequest = request;
    const isCurrent = () => !request.signal.aborted && player.track?.smolId === smolId;
    lyricsLoading = true;
    lyricsError = false;
    try {
      const response = await fetch(`${import.meta.env.PUBLIC_API_URL}/${smolId}?no_view=1`, {
        credentials: 'include',
        cache: 'no-store',
        signal: combineAbortSignals(request.signal, AbortSignal.timeout(30_000)),
      });
      if (!isCurrent()) return;
      if (!response.ok) {
        lyricsError = true;
        return;
      }
      const data = await response.json();
      if (!isCurrent()) return;
      const instrumental = Boolean(data?.kv_do?.payload?.instrumental || data?.d1?.Instrumental);
      lyricsIsInstrumental = instrumental;
      lyricsText = instrumental ? null : (data?.kv_do?.lyrics?.lyrics?.trim() || null);
      loadedLyricsSmolId = smolId;
    } catch {
      if (isCurrent()) lyricsError = true;
    } finally {
      if (isCurrent()) lyricsLoading = false;
    }
  }

  async function showLyrics() {
    const smolId = track?.smolId;
    if (!smolId) return;
    lyricsExpanded = true;
    if (loadedLyricsSmolId !== smolId && !lyricsLoading) void fetchLyricsForCurrentTrack();
    await tick();
    if (track?.smolId === smolId) lyricsCardEl?.scrollIntoView({ behavior: 'auto', block: 'nearest' });
  }

  let prevOpen = false;
  $effect(() => {
    const justOpened = open && !prevOpen;
    prevOpen = open;
    if (!open) {
      lyricsExpanded = false;
      return;
    }
    if (justOpened && initialLyricsOpen) void showLyrics();
  });

  function toggleLyrics() {
    if (lyricsExpanded) lyricsExpanded = false;
    else void showLyrics();
  }

  async function copyLyrics() {
    if (!lyricsText) return;
    try {
      await navigator.clipboard.writeText(lyricsText);
      toast.success('Lyrics copied.');
    } catch {
      toast.error('Could not copy lyrics.');
    }
  }

  async function handleShare() {
    if (!track) return;
    const url = `${window.location.origin}/${track.smolId}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: track.title, url });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Song link copied.');
      }
    } catch {
      // User dismissed share sheet.
    }
  }

  function handleAddToMixtape() {
    if (!track || isPrivateTrack) return;
    toggleDraftTrack(
      {
        id: track.smolId,
        title: track.title,
        coverUrl: track.coverUrl,
        creator: track.artist ?? null,
        public: track.public === 0 || track.public === 1 ? track.public : undefined,
      },
      { onOpen: onClose }
    );
  }

  function handleOpenSongPage() {
    if (!track) return;
    const href = `/${track.smolId}`;
    onClose();
    void navigate(href);
  }
</script>

<Sheet
  open={open && Boolean(track)}
  title="Now playing"
  fullHeight
  maxWidth="md"
  {onClose}
>
  {#if track}
    <div class="relative flex flex-col gap-6 pb-4">
      <!-- Subtle cover tint behind artwork -->
      <div
        aria-hidden="true"
        class="pointer-events-none absolute -inset-4 -z-10 overflow-hidden opacity-20"
      >
        <img
          src={`${track.coverUrl}?scale=2`}
          alt=""
          class="h-full w-full scale-110 object-cover blur-3xl"
        />
      </div>

      <!-- Playback context eyebrow -->
      {#if isRadio && player.radio}
        <div class="text-center" data-now-playing-radio-eyebrow>
          <div class="inline-flex items-center gap-1.5 rounded-full bg-accent/15 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-accent ring-1 ring-inset ring-accent/35">
            <Icon name="radio" size={12} />
            <span>Radio station</span>
          </div>
          <a
            href={`/${player.radio.seed.id}`}
            onclick={onClose}
            class="focus-ring mt-1 block truncate text-sm font-medium text-ink-1 hover:underline"
          >
            Based on {player.radio.seed.title}
          </a>
        </div>
      {:else if player.queueLabel}
        <div class="text-center">
          <div class="text-[11px] font-semibold uppercase tracking-wider text-ink-3">
            Playing from
          </div>
          <div class="mt-0.5 truncate text-sm font-medium text-ink-2">
            {player.queueLabel}
          </div>
        </div>
      {/if}

      <!-- Large cover art -->
      <div class="mx-auto w-full max-w-[340px]">
        <CoverArt src={track.coverUrl} alt="" scale={8} loading="eager" />
      </div>

      <!-- Title + artist + like -->
      <div class="flex items-start justify-between gap-3">
        <div class="min-w-0 flex-1">
          <a
            href={`/${track.smolId}`}
            onclick={onClose}
            class="focus-ring flex min-h-11 flex-col justify-center rounded"
          >
            <span class="block truncate text-2xl font-semibold text-ink-1 hover:underline">
              {track.title}
            </span>
            <span class="mt-0.5 block truncate text-sm text-ink-2">
              {track.artist || 'SMOL'}
            </span>
          </a>
        </div>
        <LikeButton
          smolId={track.smolId}
          liked={track.liked}
          iconSize={22}
          onLikeChanged={(liked) => setTrackLiked(track.smolId, liked)}
        />
      </div>

      <!-- Scrubber -->
      <div class="space-y-1.5">
        <input
          type="range"
          aria-label="Seek audio position"
          min="0"
          max={player.duration || 1}
          step="any"
          value={position}
          disabled={!player.seekable}
          oninput={(event) => {
            scrub = { key: track.key, seconds: event.currentTarget.valueAsNumber };
          }}
          onchange={(event) => {
            seek(event.currentTarget.valueAsNumber);
            scrub = null;
          }}
          onpointercancel={() => {
            scrub = null;
          }}
          onblur={() => {
            scrub = null;
          }}
          class="h-11 w-full cursor-pointer accent-accent disabled:opacity-40"
        />
        <div class="tabular flex items-center justify-between text-xs text-ink-2">
          <span>{formatTime(position)}</span>
          <span>-{formatTime(remaining)}</span>
        </div>
      </div>

      <!-- Transport controls -->
      <div class="flex items-center justify-center gap-6">
        <IconButton
          label="Previous track"
          size="lg"
          disabled={!hasQueueNav}
          onclick={previous}
        >
          <Icon name="prev" size={26} />
        </IconButton>

        <button
          type="button"
          onclick={toggle}
          disabled={!player.ready}
          aria-label={failed ? 'Retry playback' : playing || loading ? 'Pause playback' : 'Play'}
          class="focus-ring flex size-16 items-center justify-center rounded-full bg-accent text-on-accent hover:bg-accent-press disabled:opacity-50"
        >
          {#if failed}
            <Icon name="refresh" size={28} />
          {:else if loading}
            <Loader classNames="size-7" textColor="text-on-accent" />
          {:else if playing}
            <Icon name="pause" size={28} />
          {:else}
            <Icon name="play" size={28} />
          {/if}
        </button>

        <IconButton
          label="Next track"
          size="lg"
          disabled={!hasQueueNav}
          onclick={next}
        >
          <Icon name="next" size={26} />
        </IconButton>
      </div>

      {#if failed}
        <div class="flex items-center justify-between gap-3 rounded-[var(--radius-control)] bg-danger/15 px-3.5 py-2.5 text-sm text-danger ring-1 ring-inset ring-danger/35">
          <span>{player.message || 'Playback could not continue.'}</span>
          <Button variant="secondary" size="md" onclick={toggle}>Retry</Button>
        </div>
      {/if}

      <!-- Volume controls -->
      {#if player.volumeControlSupported}
        <div class="flex items-center gap-2">
          <IconButton
            label={mutedOrZero ? 'Unmute' : 'Mute'}
            pressed={mutedOrZero}
            class={mutedOrZero ? 'text-ink-3 hover:text-ink-1' : ''}
            onclick={toggleMute}
          >
            <Icon name={volumeIcon} size={18} />
          </IconButton>
          <input
            type="range"
            min="0"
            max="100"
            step="1"
            value={volumePercent}
            aria-label="Playback volume"
            aria-valuetext={mutedOrZero ? 'Muted' : `${volumePercent}%`}
            style={`--volume-pct: ${volumePercent}%`}
            oninput={(event) => {
              setVolume(event.currentTarget.valueAsNumber / 100, { commit: false });
            }}
            onchange={(event) => {
              setVolume(event.currentTarget.valueAsNumber / 100);
            }}
            class="volume-slider focus-ring h-11 min-w-0 flex-1 cursor-pointer"
          />
          <span class="tabular w-9 shrink-0 text-right text-xs text-ink-3" aria-hidden="true">
            {volumePercent}%
          </span>
        </div>
      {:else}
        <div class="flex items-center justify-center gap-2">
          <IconButton
            label={mutedOrZero ? 'Unmute' : 'Mute'}
            pressed={mutedOrZero}
            class={mutedOrZero ? 'text-ink-3 hover:text-ink-1' : ''}
            onclick={toggleMute}
          >
            <Icon name={volumeIcon} size={18} />
          </IconButton>
          <span class="text-xs text-ink-3">Use your device’s volume buttons</span>
        </div>
      {/if}

      <!-- Secondary actions -->
      <div class="flex flex-wrap items-center justify-center gap-1.5">
        {#if isRadio}
          <Button
            variant="secondary"
            size="sm"
            aria-pressed={true}
            class="min-h-11 rounded-full !bg-accent/15 px-3.5 !text-accent !ring-accent/45 hover:!bg-accent/22"
            onclick={() => {
              onClose();
              setUpNextOpen(true);
            }}
          >
            <Icon name="radio" size={16} />
            <span>Radio on</span>
            <span aria-hidden="true" class="size-1.5 shrink-0 rounded-full bg-accent"></span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            class="min-h-11 rounded-full text-ink-2 hover:text-ink-1"
            onclick={stopRadio}
          >
            <span>Stop radio</span>
          </Button>
        {:else if !isPrivateTrack}
          <Button
            variant="secondary"
            size="sm"
            class="min-h-11 rounded-full px-3.5"
            onclick={() => {
              if (!track) return;
              startRadio(track);
            }}
          >
            <Icon name="radio" size={16} />
            <span>Start Radio</span>
          </Button>
        {/if}

        {#if hasUpNext}
          <Button
            variant="ghost"
            size="sm"
            class="min-h-11"
            onclick={() => {
              onClose();
              setUpNextOpen(true);
            }}
          >
            <Icon name="queue" size={16} />
            <span>Up Next</span>
          </Button>
        {/if}

        <Button variant="ghost" size="sm" class="min-h-11" onclick={toggleLyrics}>
          <Icon name="lyrics" size={16} />
          <span>{lyricsExpanded ? 'Hide lyrics' : 'Lyrics'}</span>
        </Button>

        <Button variant="ghost" size="sm" class="min-h-11" onclick={handleShare}>
          <Icon name="share" size={16} />
          <span>Share</span>
        </Button>

        {#if userState.contractId && !isPrivateTrack}
          <Button variant="ghost" size="sm" class="min-h-11" onclick={handleAddToMixtape}>
            <Icon
              name={isInMixtape ? 'check' : 'plus-circle'}
              size={16}
              class={isInMixtape ? 'text-accent' : ''}
            />
            <span>{isInMixtape ? 'Remove from mixtape' : 'Add to mixtape'}</span>
          </Button>
        {/if}

        <Button variant="ghost" size="sm" class="min-h-11" onclick={handleOpenSongPage}>
          <Icon name="external" size={16} />
          <span>Song details</span>
        </Button>
      </div>

      <!-- Expandable static lyrics card -->
      {#if lyricsExpanded}
        <div bind:this={lyricsCardEl} class="rounded-[var(--radius-control)] bg-surface-1 p-4 ring-1 ring-inset ring-line">
          <div class="mb-2 flex items-center justify-between">
            <h3 class="text-sm font-semibold text-ink-1">Lyrics</h3>
            {#if lyricsText}
              <Button
                variant="ghost"
                size="sm"
                class="min-h-11"
                onclick={copyLyrics}
              >
                <Icon name="copy" size={14} />
                <span>Copy</span>
              </Button>
            {/if}
          </div>
          {#if lyricsLoading}
            <div class="flex justify-center py-6">
              <Loader classNames="size-5" textColor="text-ink-2" />
            </div>
          {:else if lyricsError}
            <div class="flex items-center justify-between gap-3 text-sm text-ink-2">
              <span>Could not load lyrics.</span>
              <Button variant="secondary" size="sm" class="min-h-11" onclick={() => void fetchLyricsForCurrentTrack()}>
                Try again
              </Button>
            </div>
          {:else if lyricsText}
            <div class="max-w-[65ch]">
              {#each lyricBlocks as block (block.key)}
                {#if block.kind === 'section'}
                  <p class="mt-4 mb-1 text-xs font-semibold tracking-wide text-ink-3 first:mt-0">
                    {block.text}
                  </p>
                {:else if block.kind === 'break'}
                  <div class="h-3" aria-hidden="true"></div>
                {:else}
                  <p class="[overflow-wrap:anywhere] text-base leading-relaxed text-ink-1/90">{block.text}</p>
                {/if}
              {/each}
            </div>
          {:else}
            <p class="text-sm text-ink-2">
              {lyricsIsInstrumental ? 'This is an instrumental track.' : 'No lyrics available for this song.'}
            </p>
          {/if}
        </div>
      {/if}
    </div>
  {/if}
</Sheet>
