<script lang="ts">
  import { onMount } from 'svelte';
  import {
    attach,
    next,
    player,
    previous,
    seek,
    setTrackLiked,
    setUpNextOpen,
    setVolume,
    startRadio,
    toggle,
    toggleMute,
    toggleUpNext,
  } from '../../stores/audio.svelte';
  import CoverArt from '../ui/CoverArt.svelte';
  import Icon, { type IconName } from '../ui/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import LikeButton from '../ui/LikeButton.svelte';
  import Loader from '../ui/Loader.svelte';
  import { dismissToastsByTag } from '../../stores/toast.svelte';
  import { formatTime } from '../../utils/time';

  let element: HTMLAudioElement;
  let sheetOpen = $state(false);
  let openWithLyrics = $state(false);

  function openSheet(withLyrics = false) {
    dismissToastsByTag('radio-status');
    openWithLyrics = withLyrics;
    sheetOpen = true;
  }
  let NowPlayingSheetComp = $state<typeof import('./NowPlayingSheet.svelte').default | null>(null);
  let UpNextPanelComp = $state<typeof import('./UpNextPanel.svelte').default | null>(null);
  let scrub = $state<{ key: string; seconds: number } | null>(null);

  onMount(() => attach(element));

  $effect(() => {
    if (sheetOpen && !NowPlayingSheetComp) {
      void import('./NowPlayingSheet.svelte').then((mod) => {
        NowPlayingSheetComp = mod.default;
      });
    }
  });

  $effect(() => {
    if (player.upNextOpen && !UpNextPanelComp) {
      void import('./UpNextPanel.svelte').then((mod) => {
        UpNextPanelComp = mod.default;
      });
    }
  });

  const track = $derived(player.track);
  const position = $derived(track && scrub?.key === track.key ? scrub.seconds : player.currentTime);
  const progress = $derived(player.duration > 0 ? Math.min(1, position / player.duration) : 0);
  const loading = $derived(player.status === 'loading' || player.buffering);
  const playing = $derived(player.status === 'playing');
  const failed = $derived(player.status === 'error');
  const actionLabel = $derived(failed ? 'Retry' : playing || loading ? 'Pause' : 'Play');
  const isRadio = $derived(player.mode === 'radio' && Boolean(player.radio));
  const canStartTrackRadio = $derived(Boolean(track && track.public !== 0));
  const showEndedRadioOffer = $derived(
    Boolean(player.endedSingleTrack && !isRadio && canStartTrackRadio && !failed)
  );
  const hasQueueNav = $derived(player.queue.length > 1);
  const hasUpNext = $derived(isRadio || player.queue.length > 1);
  const mutedOrZero = $derived(player.muted || player.volume <= 0);
  const volumePercent = $derived(mutedOrZero ? 0 : Math.round(player.volume * 100));
  const volumeIcon = $derived<IconName>(
    mutedOrZero ? 'volume-mute' : player.volume < 0.5 ? 'volume-low' : 'volume-high'
  );

  $effect(() => {
    if (!player.track && sheetOpen) {
      sheetOpen = false;
    }
  });
</script>

{#if track}
  <section
    id="audio-player"
    aria-label="Audio player"
    data-radio-active={isRadio ? 'true' : 'false'}
    class={`@container fixed left-[max(0.5rem,env(safe-area-inset-left,0px))] right-[max(0.5rem,env(safe-area-inset-right,0px))] bottom-[calc(var(--tabbar-h)+env(safe-area-inset-bottom,0px)+8px)] z-30 overflow-hidden rounded-[var(--radius-control)] bg-surface-2/92 ring-1 ring-inset backdrop-blur-xl transition-colors lg:left-0 lg:right-0 lg:bottom-0 lg:rounded-none lg:border-t lg:ring-0 lg:bg-surface-2/95 ${
      isRadio
        ? 'ring-accent/40 lg:border-t-accent/55'
        : 'ring-line-strong lg:border-t-line'
    }`}
  >
    <div class="mx-auto flex h-16 max-w-[var(--content-max)] items-center gap-2 px-2.5 lg:grid lg:h-[72px] lg:grid-cols-[minmax(160px,1fr)_minmax(180px,1.25fr)_minmax(max-content,1fr)] lg:gap-4 lg:pl-[max(2rem,env(safe-area-inset-left,0px))] lg:pr-[max(2rem,env(safe-area-inset-right,0px))]">
      <!-- Track info: tapping opens NowPlayingSheet on mobile; title links directly on desktop -->
      <div class="flex min-w-0 flex-1 items-center gap-3">
        <button
          type="button"
          onclick={() => openSheet(false)}
          aria-label={`Open now playing for ${track.title}`}
          class="focus-ring flex min-w-0 flex-1 items-center gap-3 rounded-[var(--radius-media)] text-left lg:flex-initial"
        >
          <CoverArt src={track.coverUrl} alt="" scale={4} class="size-11 shrink-0 lg:size-12" />
          <div class="min-w-0 flex-1 lg:hidden">
            <div class="truncate text-[15px] font-medium leading-tight text-ink-1">
              {track.title}
            </div>
            <div class="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink-2">
              {#if isRadio}
                <span
                  data-dock-radio-pill
                  class="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/15 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-accent ring-1 ring-inset ring-accent/35"
                >
                  <Icon name="radio" size={10} class="shrink-0" />
                  <span>Radio</span>
                </span>
              {/if}
              <span class="truncate">
                {failed ? player.message : player.status === 'loading' ? 'Loading audio…' : player.buffering ? 'Buffering…' : track.artist || 'SMOL'}
              </span>
            </div>
          </div>
        </button>

        <div class="hidden min-w-0 flex-1 lg:block">
          <a
            href={`/${track.smolId}`}
            class="focus-ring flex min-h-11 flex-col justify-center rounded"
          >
            <span class="block truncate text-sm font-medium leading-tight text-ink-1 hover:underline">
              {track.title}
            </span>
            {#if isRadio && player.radio}
              <span
                class="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-ink-2"
                data-dock-radio-caption
              >
                <span class="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/15 px-1.5 py-px text-[10px] font-semibold uppercase tracking-wide text-accent ring-1 ring-inset ring-accent/35">
                  <Icon name="radio" size={10} class="shrink-0" />
                  <span>Radio</span>
                </span>
                <span class="truncate">Based on {player.radio.seed.title}</span>
              </span>
            {:else}
              <span class="block truncate text-xs text-ink-2">
                {track.artist || 'SMOL'}
              </span>
            {/if}
          </a>
        </div>

        <div class="hidden lg:block">
          <LikeButton
            smolId={track.smolId}
            liked={track.liked}
            onLikeChanged={(liked) => setTrackLiked(track.smolId, liked)}
          />
        </div>
      </div>

      <!-- Center transport + desktop scrubber -->
      <div class="flex shrink-0 items-center gap-1 lg:min-w-0 lg:flex-col lg:justify-center lg:gap-1">
        <div class="flex items-center gap-1 lg:gap-2">
          <div class="hidden lg:block">
            <IconButton label="Previous track" disabled={!hasQueueNav} onclick={previous}>
              <Icon name="prev" size={18} />
            </IconButton>
          </div>

          <div class="lg:hidden">
            <LikeButton
              smolId={track.smolId}
              liked={track.liked}
              onLikeChanged={(liked) => setTrackLiked(track.smolId, liked)}
            />
          </div>

          <button
            type="button"
            onclick={toggle}
            disabled={!player.ready}
            aria-label={actionLabel}
            class={`focus-ring inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-full disabled:opacity-50 ${
              failed
                ? 'bg-danger/20 px-3 text-sm font-medium text-danger'
                : 'bg-accent text-on-accent hover:bg-accent-press lg:size-10'
            }`}
          >
            {#if failed}
              <span>Retry</span>
            {:else if loading}
              <Loader classNames="size-5" textColor="text-on-accent" />
            {:else if playing}
              <Icon name="pause" size={20} />
            {:else}
              <Icon name="play" size={20} />
            {/if}
          </button>

          {#if hasQueueNav}
            <IconButton label="Next track" onclick={next}>
              <Icon name="next" size={18} />
            </IconButton>
          {:else if showEndedRadioOffer}
            <button
              type="button"
              onclick={() => startRadio(track)}
              data-dock-keep-going
              class="focus-ring inline-flex min-h-9 items-center gap-1.5 rounded-full bg-surface-3 px-3 text-xs font-medium text-ink-1 ring-1 ring-inset ring-line-strong hover:bg-surface-3/80"
            >
              <Icon name="radio" size={14} />
              <span>Keep going</span>
            </button>
          {/if}
        </div>

        {#if player.seekable}
          <div class="hidden w-full min-w-0 items-center gap-2 text-[11px] text-ink-2 tabular lg:flex">
            <span class="shrink-0">{formatTime(position)}</span>
            <input
              type="range"
              aria-label="Seek audio"
              min="0"
              max={player.duration}
              step="any"
              value={position}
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
              class="h-4 min-w-0 flex-1 cursor-pointer accent-accent"
            />
            <span class="shrink-0">{formatTime(player.duration)}</span>
          </div>
        {/if}
      </div>

      <!-- Desktop right: Volume (container-width gated) + Lyrics shortcut + Expand player -->
      <div class="hidden min-w-0 items-center justify-end gap-1 lg:flex">
        <div class="hidden items-center @[660px]:flex">
          <IconButton
            label={mutedOrZero ? 'Unmute' : 'Mute'}
            pressed={mutedOrZero}
            class={mutedOrZero ? 'text-ink-3 hover:text-ink-1' : ''}
            onclick={toggleMute}
          >
            <Icon name={volumeIcon} size={18} />
          </IconButton>
          {#if player.volumeControlSupported}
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
              class="volume-slider focus-ring hidden h-11 w-20 cursor-pointer @[860px]:block @[1150px]:w-24"
            />
          {/if}
        </div>
        {#if canStartTrackRadio || isRadio}
          <div class="hidden @[740px]:inline-flex">
            <IconButton
              label={isRadio ? 'Radio active, open Up Next' : 'Start Radio from this song'}
              pressed={isRadio}
              class={isRadio ? '!bg-accent/15 !text-accent ring-1 ring-inset ring-accent/40 hover:!bg-accent/22' : ''}
              onclick={() => {
                if (isRadio) {
                  toggleUpNext();
                } else {
                  startRadio(track);
                }
              }}
            >
              <Icon
                name="radio"
                size={18}
                class={player.radio?.loading ? 'motion-safe:animate-pulse' : ''}
              />
              {#if isRadio}
                <span
                  aria-hidden="true"
                  class="pointer-events-none absolute bottom-1.5 size-1 rounded-full bg-accent"
                ></span>
              {/if}
            </IconButton>
          </div>
        {/if}
        {#if hasUpNext}
          <IconButton
            label="Up Next"
            pressed={player.upNextOpen}
            class={player.upNextOpen ? 'bg-surface-3 text-ink-1' : ''}
            onclick={toggleUpNext}
          >
            <Icon name="queue" size={18} />
          </IconButton>
        {/if}
        <IconButton label="Lyrics" onclick={() => openSheet(true)}>
          <Icon name="lyrics" size={18} />
        </IconButton>
        <IconButton label="Expand player" onclick={() => openSheet(false)}>
          <Icon name="arrow-up" size={18} />
        </IconButton>
      </div>
    </div>

    <!-- Single live status region for screen readers and playback feedback -->
    <div role="status" class="sr-only">
      {#if failed}
        {player.message}
      {:else if player.status === 'loading'}
        Loading audio…
      {:else if player.buffering}
        Buffering…
      {/if}
    </div>

    <!-- 2px edge progress bar on mobile -->
    <div class="h-0.5 w-full bg-line lg:hidden" aria-hidden="true">
      <div
        class="h-full bg-accent"
        style={`width: ${(progress * 100).toFixed(2)}%`}
      ></div>
    </div>
  </section>
{/if}

{#if NowPlayingSheetComp}
  <NowPlayingSheetComp open={sheetOpen} initialLyricsOpen={openWithLyrics} onClose={() => { sheetOpen = false; openWithLyrics = false; }} />
{/if}

{#if UpNextPanelComp}
  <UpNextPanelComp open={player.upNextOpen} onClose={() => setUpNextOpen(false)} />
{/if}

<!-- Single persistent audio element for the entire application -->
<audio preload="auto" bind:this={element}></audio>
