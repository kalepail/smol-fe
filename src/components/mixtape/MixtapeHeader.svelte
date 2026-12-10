<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { MixtapeDetail } from '../../services/api/mixtapes';
  import { shortenAddress } from '../../utils/address';
  import { toast } from '../../stores/toast.svelte';
  import MixtapeCollage from '../ui/MixtapeCollage.svelte';
  import Button from '../ui/Button.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Icon from '../ui/Icon.svelte';

  /**
   * Presentational mixtape header (Report 30 §7 + Report 24 §5.3).
   * Each role owns its own slot so creator chrome (24) and collector chrome
   * (30) layer in without touching each other:
   *   ownerBanner  → 24 hidden-status callout (creator only, above everything)
   *   ownerChip    → 24 Listed / Hidden chip in the meta line (creator only)
   *   ownerActions → 24 [Edit] [⋯] in the action row, after playback
   *   collectSlot  → 30 CollectCard (everyone); never in the action row
   */
  interface Props {
    mixtape: MixtapeDetail;
    coverUrls: (string | null)[];
    playback: { isPlaying: boolean; canPlay: boolean; onToggle: () => void; onShuffle?: () => void };
    ownerBanner?: Snippet;
    ownerChip?: Snippet;
    ownerActions?: Snippet;
    collectSlot?: Snippet;
  }

  let { mixtape, coverUrls, playback, ownerBanner, ownerChip, ownerActions, collectSlot }: Props = $props();

  const leadCoverUrl = $derived(coverUrls.find((url): url is string => Boolean(url)) ?? null);

  let descriptionExpanded = $state(false);
  let descClamped = $state(false);
  let descEl = $state<HTMLParagraphElement | null>(null);

  $effect(() => {
    mixtape.id;
    mixtape.description;
    descriptionExpanded = false;
  });

  $effect(() => {
    const el = descEl;
    if (!el || !mixtape.description || descriptionExpanded) return;

    const measure = () => {
      if (el.clientHeight === 0) return;
      descClamped = el.scrollHeight > el.clientHeight + 2;
    };
    measure();

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  });

  async function handleShare() {
    const url = `${window.location.origin}/mixtapes/${encodeURIComponent(mixtape.id)}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: mixtape.title, url });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Mixtape link copied.');
      }
    } catch {
      // User cancelled native share.
    }
  }
</script>

<header class="relative isolate flex flex-col gap-5">
  {#if leadCoverUrl}
    <div
      aria-hidden="true"
      class="pointer-events-none absolute -inset-x-4 -top-6 -z-10 h-64 overflow-hidden opacity-25 [mask-image:linear-gradient(to_bottom,black_30%,transparent)]"
    >
      <img
        src={leadCoverUrl.includes('?') ? leadCoverUrl : `${leadCoverUrl}?scale=4`}
        alt=""
        class="h-full w-full scale-110 object-cover blur-3xl"
      />
    </div>
  {/if}

  {@render ownerBanner?.()}

  <div
    class="grid grid-cols-1 gap-5 md:grid-cols-[224px_minmax(0,1fr)] md:items-end md:gap-7 lg:grid-cols-[224px_minmax(0,1fr)_340px]"
  >
    <div class="mx-auto w-full max-w-[min(220px,30dvh)] md:mx-0 md:max-w-none">
      <MixtapeCollage {coverUrls} alt={mixtape.title} />
    </div>

    <div class="flex min-w-0 flex-col items-center gap-4 text-center md:items-start md:text-left">
      <div class="flex flex-col items-center space-y-1.5 md:items-start">
        <h1 class="[overflow-wrap:anywhere] text-2xl font-semibold tracking-tight text-ink-1 sm:text-3xl lg:text-4xl">
          {mixtape.title}
        </h1>
        <p class="tabular flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1 text-sm text-ink-2 md:justify-start">
          {#if mixtape.creator}
            <a
              href={`/artists/${encodeURIComponent(mixtape.creator)}`}
              class="focus-ring inline-flex items-center gap-0.5 rounded font-medium text-accent hover:underline"
            >
              <span>{mixtape.creatorName || shortenAddress(mixtape.creator)}</span>
              <Icon name="chevron-right" size={13} />
            </a>
            <span aria-hidden="true">·</span>
          {/if}
          <span>{mixtape.trackCount} {mixtape.trackCount === 1 ? 'song' : 'songs'}</span>
          {#if ownerChip}
            <span aria-hidden="true">·</span>
            {@render ownerChip()}
          {/if}
        </p>
        {#if mixtape.description}
          <p
            bind:this={descEl}
            class={`max-w-[65ch] [overflow-wrap:anywhere] text-sm leading-relaxed text-ink-2 ${descriptionExpanded ? '' : 'line-clamp-2 sm:line-clamp-3'}`}
          >
            {mixtape.description}
          </p>
          {#if descClamped || descriptionExpanded}
            <button
              type="button"
              aria-expanded={descriptionExpanded}
              onclick={() => (descriptionExpanded = !descriptionExpanded)}
              class="focus-ring -my-2 inline-flex min-h-11 items-center rounded px-1 text-xs font-medium text-ink-1 hover:underline md:-ml-1 md:self-start"
            >
              {descriptionExpanded ? 'Show less' : 'More'}
            </button>
          {/if}
        {/if}
      </div>

      <div class="flex w-full flex-wrap items-center justify-center gap-2 md:w-auto md:justify-start">
        <Button
          variant="primary"
          disabled={!playback.canPlay}
          onclick={playback.onToggle}
          class="min-w-28 flex-1 rounded-full px-6 md:flex-none"
        >
          <Icon name={playback.isPlaying ? 'pause' : 'play'} size={18} />
          <span>{playback.isPlaying ? 'Pause' : 'Play'}</span>
        </Button>

        {#if playback.onShuffle}
          <Button
            variant="secondary"
            disabled={!playback.canPlay}
            onclick={playback.onShuffle}
            class="min-w-28 flex-1 rounded-full px-5 md:flex-none"
          >
            <Icon name="shuffle" size={17} />
            <span>Shuffle</span>
          </Button>
        {/if}

        <IconButton label="Share mixtape" variant="surface" onclick={handleShare}>
          <Icon name="share" size={20} />
        </IconButton>

        {@render ownerActions?.()}
      </div>
    </div>

    {#if collectSlot}
      <div class="min-w-0 md:col-span-2 lg:col-span-1 lg:self-end">
        {@render collectSlot()}
      </div>
    {/if}
  </div>
</header>
