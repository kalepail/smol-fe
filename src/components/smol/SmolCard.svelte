<script lang="ts">
  import type { Smol } from '../../types/domain';
  import LikeButton from '../ui/LikeButton.svelte';
  import MiniAudioPlayer from '../audio/MiniAudioPlayer.svelte';
  import CoverArt from '../ui/CoverArt.svelte';
  import Icon from '../ui/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import { toast } from '../../stores/toast.svelte';
  import { player } from '../../stores/audio.svelte';
  import { trackKey } from '../../utils/track';
  import { shortenAddress } from '../../utils/address';
  import { userState } from '../../stores/user.svelte';
  import { mixtapeAddChipsVisible, mixtapeTrackIds } from '../../stores/mixtape.svelte';

  interface Props {
    smol: Smol;
    likeDisabled?: boolean;
    showShare?: boolean;
    likeBusy?: boolean;
    onPlay: () => void;
    onLikeChanged: (liked: boolean) => void;
    onAddToMixtape: () => void;
  }

  let {
    smol,
    likeDisabled = false,
    showShare = false,
    likeBusy = false,
    onPlay,
    onLikeChanged,
    onAddToMixtape,
  }: Props = $props();

  const pending = $derived(smol.generation);
  const key = $derived(!pending && smol.Song_1 ? trackKey(smol.Id, smol.Song_1) : null);
  const isNowPlaying = $derived(Boolean(key && player.track?.key === key));
  const isInMixtape = $derived(mixtapeTrackIds.current.has(smol.Id));
  const isPublicSmol = $derived(smol.Public !== 0);
  const showMixtapeChip = $derived(!pending && Boolean(userState.contractId) && mixtapeAddChipsVisible.current);
  const songLabel = $derived(smol.Title || 'song');
  const subtitle = $derived(
    pending
      ? (pending.failed ? 'Couldn’t create song' : 'Creating…')
      : smol.Username || smol.Creator || smol.artist || smol.author || (smol.Address ? shortenAddress(smol.Address) : '')
  );
  async function copySongLink() {
    const url = new URL(`/${smol.Id}`, window.location.origin).href;
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Song link copied.');
    } catch {
      toast.error('Could not copy the song link. Open the song to copy its address.');
    }
  }
</script>

<article class="group flex min-w-0 flex-col gap-2">
  <div
    class={`relative rounded-[var(--radius-media)] ${
      isNowPlaying ? 'ring-2 ring-accent ring-offset-2 ring-offset-canvas' : ''
    }`}
  >
    <a
      href={`/${smol.Id}`}
      class="focus-ring block rounded-[var(--radius-media)]"
      aria-label={`Open ${songLabel}`}
    >
      <CoverArt id={pending?.hasImage === false ? null : smol.Id} alt="" scale={4} />
    </a>

    {#if !pending && !isPublicSmol}
      <div class="absolute top-1.5 left-1.5 z-10">
        <span
          title={showMixtapeChip ? 'Private songs cannot be added to mixtapes' : 'Private song'}
          class="inline-flex min-h-9 items-center rounded-full bg-canvas/85 px-2.5 text-xs text-ink-2 ring-1 ring-inset ring-line backdrop-blur-sm"
        >
          Private
        </span>
      </div>
    {:else if showMixtapeChip}
      <div class="absolute top-1.5 left-1.5 z-10">
        {#if isInMixtape}
          <button
            type="button"
            aria-label={`Remove ${songLabel} from mixtape`}
            aria-pressed="true"
            class="focus-ring inline-flex min-h-11 items-center gap-1 rounded-full bg-accent px-3 text-xs font-semibold text-on-accent hover:bg-accent-press"
            onclick={(event) => {
              event.stopPropagation();
              onAddToMixtape();
            }}
          >
            <Icon name="check" size={14} />
            <span>Added</span>
          </button>
        {:else}
          <button
            type="button"
            aria-label={`Add ${songLabel} to mixtape`}
            aria-pressed="false"
            class="focus-ring inline-flex min-h-11 items-center gap-1 rounded-full bg-canvas/85 px-3 text-xs font-medium text-ink-1 ring-1 ring-inset ring-line-strong backdrop-blur-sm hover:bg-surface-2"
            onclick={(event) => {
              event.stopPropagation();
              onAddToMixtape();
            }}
          >
            <Icon name="plus" size={14} />
            <span>Add</span>
          </button>
        {/if}
      </div>
    {/if}

    {#if key || (showShare && isPublicSmol)}
      <!-- Subtle bottom scrim on pointer hover or keyboard focus so overlay controls stay legible over bright art -->
      <div
        aria-hidden="true"
        class="pointer-events-none absolute inset-x-0 bottom-0 h-20 rounded-b-[var(--radius-media)] bg-gradient-to-t from-canvas/70 via-canvas/20 to-transparent opacity-0 transition-opacity duration-150 ease-out motion-reduce:transition-none [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-has-[:focus-visible]:opacity-100"
      ></div>
    {/if}

    {#if showShare && isPublicSmol}
      <!-- Desktop-only on card hover/keyboard focus; mobile shares from song detail & Now Playing -->
      <div
        data-card-share
        class="absolute bottom-1 left-1 z-10 hidden [@media(hover:hover)]:block [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:translate-y-1 [@media(hover:hover)]:transition-[opacity,transform] [@media(hover:hover)]:duration-150 [@media(hover:hover)]:ease-out motion-reduce:translate-y-0 motion-reduce:transition-none [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-hover:translate-y-0 [@media(hover:hover)]:group-has-[:focus-visible]:opacity-100 [@media(hover:hover)]:group-has-[:focus-visible]:translate-y-0"
      >
        <IconButton
          label={`Copy link to ${songLabel}`}
          variant="surface"
          class="!bg-canvas/70 !ring-white/15 backdrop-blur-md hover:!bg-surface-2"
          onclick={copySongLink}
        >
          <Icon name="share" size={17} />
        </IconButton>
      </div>
    {/if}

    {#if key}
      <!-- Always visible on touch devices or when now-playing; revealed on hover/keyboard focus on pointer devices -->
      <div
        data-card-play
        class={`absolute right-1 bottom-1 z-10 ${
          isNowPlaying
            ? 'opacity-100'
            : 'opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:translate-y-1 [@media(hover:hover)]:transition-[opacity,transform] [@media(hover:hover)]:duration-150 [@media(hover:hover)]:ease-out motion-reduce:translate-y-0 motion-reduce:transition-none [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:group-hover:translate-y-0 [@media(hover:hover)]:group-has-[:focus-visible]:opacity-100 [@media(hover:hover)]:group-has-[:focus-visible]:translate-y-0'
        }`}
      >
        <MiniAudioPlayer
          trackKey={key}
          onToggle={onPlay}
          label={smol.Title}
          variant="overlay"
        />
      </div>
    {/if}
  </div>

  <div class="flex min-w-0 items-start justify-between gap-1">
    <div class="min-w-0 flex-1 pt-0.5">
      <a
        href={`/${smol.Id}`}
        class="focus-ring block rounded text-[15px] font-medium leading-5 text-ink-1 line-clamp-2 hover:underline"
      >
        {smol.Title || 'Untitled Smol'}
      </a>
      {#if subtitle}
        <p class="mt-0.5 truncate text-[13px] text-ink-2">
          {subtitle}
        </p>
      {/if}
    </div>

    <!-- Always visible on touch devices; revealed on hover on pointer devices when unliked -->
    <div
      class={`-mr-2 -mt-1 shrink-0 ${
        smol.Liked
          ? 'opacity-100'
          : 'opacity-100 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-within:opacity-100'
      }`}
    >
      <LikeButton
        smolId={smol.Id}
        liked={smol.Liked || false}
        disabled={Boolean(pending) || likeDisabled}
        busy={likeBusy}
        iconSize={18}
        onLikeChanged={onLikeChanged}
      />
    </div>
  </div>
</article>
