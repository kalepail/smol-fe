<script lang="ts">
  import { onMount } from 'svelte';
  import SmolGrid from './smol/SmolGrid.svelte';
  import Button from './ui/Button.svelte';
  import CoverArt from './ui/CoverArt.svelte';
  import IconButton from './ui/IconButton.svelte';
  import Icon from './ui/Icon.svelte';
  import { player, playQueue, playSmolQueue, toggle } from '../stores/audio.svelte';
  import { toast } from '../stores/toast.svelte';
  import type { ArtistProfile, ArtistSmolsResponse } from '../types/api';
  import type { Smol } from '../types/domain';
  import { shortenAddress } from '../utils/address';
  import { toTrack } from '../utils/track';

  interface Props {
    address: string;
    initialData?: ArtistSmolsResponse | null;
  }

  let { address, initialData = null }: Props = $props();

  let loadedData = $state<{
    address: string;
    smols: Smol[];
    hasMore: boolean;
    artist?: ArtistProfile | null;
  } | null>(null);
  let usernameOverride = $state<{ address: string; username: string | null } | null>(null);

  $effect(() => {
    address;
    usernameOverride = null;
  });

  onMount(() => {
    const handleUsernameChanged = (event: Event) => {
      const detail = (event as CustomEvent<{ address: string; username: string | null }>).detail;
      if (detail?.address === address) {
        usernameOverride = { address: detail.address, username: detail.username };
      }
    };
    window.addEventListener('smol:username-changed', handleUsernameChanged);
    return () => window.removeEventListener('smol:username-changed', handleUsernameChanged);
  });

  const clientData = $derived(loadedData?.address === address ? loadedData : null);
  const artistSmols = $derived(clientData ? clientData.smols : (initialData?.smols ?? []));
  const resolvedArtist = $derived(
    clientData?.artist !== undefined ? clientData.artist : (initialData?.artist ?? null)
  );
  const resolvedUsername = $derived(
    usernameOverride?.address === address
      ? usernameOverride.username
      : resolvedArtist?.Username ||
          artistSmols.find((smol) => smol.Username || smol.Creator)?.Username ||
          artistSmols.find((smol) => smol.Username || smol.Creator)?.Creator ||
          null
  );
  const hasUsername = $derived(Boolean(resolvedUsername));
  const displayName = $derived(resolvedUsername || shortenAddress(address));
  const shortAddr = $derived(shortenAddress(address));
  const artistEndpoint = $derived(`artists/${encodeURIComponent(address)}/smols`);
  const playableSmols = $derived(artistSmols.filter((smol) => Boolean(smol.Song_1)));
  const leadCoverId = $derived(artistSmols[0]?.Id ?? null);
  const apiUrl = $derived((import.meta.env.PUBLIC_API_URL || '').replace(/\/$/, ''));
  const leadCoverSrc = $derived(leadCoverId && apiUrl ? `${apiUrl}/image/${leadCoverId}.png?scale=4` : null);
  const queueId = $derived(`artist:${address}`);
  const ownsQueue = $derived(player.queueId === queueId);
  const isPlaying = $derived(ownsQueue && (player.status === 'playing' || player.status === 'loading'));
  const canPlay = $derived(player.ready && playableSmols.length > 0);
  const songCount = $derived(
    clientData ? clientData.smols.length : (initialData?.smols?.length ?? null)
  );
  const hasMore = $derived(
    clientData ? clientData.hasMore : Boolean(initialData?.pagination?.hasMore)
  );
  const songCountLabel = $derived.by(() => {
    if (songCount === null) return null;
    if (hasMore) return `${songCount}+ songs`;
    return `${songCount} ${songCount === 1 ? 'song' : 'songs'}`;
  });

  function handlePlay() {
    if (ownsQueue && player.track) {
      toggle();
      return;
    }
    if (playableSmols.length === 0) return;
    playSmolQueue(playableSmols, playableSmols[0], { id: queueId, album: displayName, wrap: true });
  }

  function handleShuffle() {
    const tracks = playableSmols.map((smol) => toTrack(smol)).filter((track) => track !== null);
    if (tracks.length === 0) return;
    for (let i = tracks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [tracks[i], tracks[j]] = [tracks[j], tracks[i]];
    }
    if (tracks.length > 1 && player.track && tracks[0].key === player.track.key) {
      [tracks[0], tracks[1]] = [tracks[1], tracks[0]];
    }
    playQueue(tracks, 0, { id: queueId, album: displayName, wrap: true });
  }

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(address);
      toast.success('Artist address copied.');
    } catch {
      toast.error('Could not copy address.');
    }
  }

  async function shareArtist() {
    const url = `${window.location.origin}/artists/${encodeURIComponent(address)}`;
    try {
      if (navigator.share) {
        await navigator.share({ title: displayName, url });
      } else {
        await navigator.clipboard.writeText(url);
        toast.success('Artist link copied.');
      }
    } catch {
      // User cancelled native share.
    }
  }
</script>

<section class="relative isolate overflow-hidden border-b border-line bg-surface-1/60 py-6 sm:py-8">
  {#if leadCoverSrc}
    <div
      aria-hidden="true"
      class="pointer-events-none absolute inset-x-0 top-0 -z-10 h-full overflow-hidden opacity-25 [mask-image:linear-gradient(to_bottom,black_20%,transparent)]"
    >
      <img src={leadCoverSrc} alt="" class="h-full w-full scale-110 object-cover blur-3xl" />
    </div>
  {/if}

  <div class="app-container flex flex-col items-center gap-5 text-center sm:flex-row sm:items-end sm:gap-6 sm:text-left">
    {#if leadCoverId}
      <div class="size-28 shrink-0 sm:size-32">
        <CoverArt id={leadCoverId} alt={displayName} scale={4} loading="eager" />
      </div>
    {/if}

    <div class="flex min-w-0 flex-1 flex-col items-center gap-3 sm:items-start">
      <div class="min-w-0 space-y-1.5">
        <h1 class="[overflow-wrap:anywhere] text-2xl font-semibold tracking-tight text-ink-1 sm:text-3xl lg:text-4xl">
          {displayName}
        </h1>
        <div class="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-sm text-ink-2 sm:justify-start">
          {#if songCountLabel}
            <span class="tabular">{songCountLabel}</span>
            <span aria-hidden="true">·</span>
          {/if}
          {#if hasUsername}
            <code class="font-mono text-xs text-ink-2" title={address}>{shortAddr}</code>
          {/if}
          <Button variant="ghost" size="sm" class="min-h-11" title={address} onclick={copyAddress}>
            <Icon name="copy" size={14} />
            <span>{hasUsername ? 'Copy' : 'Copy address'}</span>
          </Button>
        </div>
      </div>

      <div class="flex w-full flex-wrap items-center justify-center gap-2 sm:w-auto sm:justify-start">
        {#if playableSmols.length > 0}
          <Button
            variant="primary"
            disabled={!canPlay}
            onclick={handlePlay}
            class="min-w-28 flex-1 rounded-full px-6 sm:flex-none"
          >
            <Icon name={isPlaying ? 'pause' : 'play'} size={18} />
            <span>{isPlaying ? 'Pause' : 'Play'}</span>
          </Button>
          {#if playableSmols.length > 1}
            <Button
              variant="secondary"
              disabled={!canPlay}
              onclick={handleShuffle}
              class="min-w-28 flex-1 rounded-full px-5 sm:flex-none"
            >
              <Icon name="shuffle" size={17} />
              <span>Shuffle</span>
            </Button>
          {/if}
        {/if}

        <IconButton label="Share artist" variant="surface" onclick={shareArtist}>
          <Icon name="share" size={20} />
        </IconButton>
      </div>
    </div>
  </div>
</section>

<SmolGrid
  endpoint={artistEndpoint}
  {initialData}
  emptyTitle={`No public songs from ${displayName} yet`}
  emptyDescription="Check back later."
  onDataLoaded={(snapshot) => {
    loadedData = { address, ...snapshot };
  }}
/>
