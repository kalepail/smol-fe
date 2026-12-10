<script lang="ts">
  import { onMount } from 'svelte';
  import {
    getRadioMixtapeTracks,
    jumpToQueueIndex,
    player,
    removeFromQueue,
    startRadio,
    stopRadio,
  } from '../../stores/audio.svelte';
  import { userState } from '../../stores/user.svelte';
  import { openAuthSheet } from '../../stores/authSheet.svelte';
  import { confirmAction } from '../../stores/confirm.svelte';
  import {
    mixtapeDraftHasContent,
    openMixtapeSheet,
  } from '../../stores/mixtape.svelte';
  import { applyDraftPayload } from '../../stores/mixtape/state.svelte';
  import { patchMixtapeDraft } from '../../services/api/mixtapeDraft';
  import { toast } from '../../stores/toast.svelte';
  import Sheet from '../ui/Sheet.svelte';
  import CoverArt from '../ui/CoverArt.svelte';
  import Button from '../ui/Button.svelte';
  import Icon from '../ui/Icon.svelte';
  import IconButton from '../ui/IconButton.svelte';
  import Loader from '../ui/Loader.svelte';

  interface Props {
    open: boolean;
    onClose: () => void;
  }

  let { open, onClose }: Props = $props();

  let savingMixtape = $state(false);
  let isDesktop = $state(false);

  onMount(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    const sync = () => {
      isDesktop = mq.matches;
    };
    sync();
    mq.addEventListener('change', sync);
    const onKeydown = (event: KeyboardEvent) => {
      if (open && isDesktop && event.key === 'Escape' && !document.querySelector('dialog[open]')) {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeydown);
    return () => {
      mq.removeEventListener('change', sync);
      window.removeEventListener('keydown', onKeydown);
    };
  });

  const isRadio = $derived(player.mode === 'radio' && Boolean(player.radio));
  const radio = $derived(player.radio);
  const currentTrack = $derived(player.track);
  const upcoming = $derived(
    player.index >= 0 ? player.queue.slice(player.index + 1) : []
  );
  const lastTrack = $derived(
    player.queue.length > 0 ? player.queue[player.queue.length - 1] : null
  );

  async function handleSaveAsMixtape() {
    if (!radio || savingMixtape) return;
    if (!userState.contractId) {
      openAuthSheet();
      return;
    }

    const tracks = getRadioMixtapeTracks();
    if (tracks.length === 0) {
      toast.error('No public songs in this station to save.');
      return;
    }

    if (mixtapeDraftHasContent.current) {
      const confirmed = await confirmAction({
        title: 'Replace current mixtape draft?',
        message: 'Your current unsaved mixtape draft will be replaced with songs from this radio station.',
        confirmLabel: 'Replace draft',
      });
      if (!confirmed) return;
    }

    savingMixtape = true;
    try {
      const title = `${radio.seed.title} Radio`.slice(0, 80);
      const desc = `Started from ${radio.seed.title} Radio on SMOL.`;
      const draft = await patchMixtapeDraft({
        title,
        desc,
        smols: tracks.map((t) => t.smolId),
      });
      if (userState.contractId) {
        applyDraftPayload(userState.contractId, draft, { broadcast: true });
      }
      onClose();
      openMixtapeSheet('builder');
      toast.success(`Loaded ${draft.tracks.length} songs into your mixtape draft.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not save station to mixtape draft.');
    } finally {
      savingMixtape = false;
    }
  }

  function handleRadioFromLast() {
    if (!lastTrack || lastTrack.public === 0) return;
    startRadio(lastTrack);
  }
</script>

{#snippet panelBody()}
  <div class="flex flex-col gap-5 pb-4" data-up-next-body>
    {#if isRadio && radio}
      <!-- Station provenance card -->
      <div class="rounded-[var(--radius-control)] bg-accent/[0.06] p-3.5 ring-1 ring-inset ring-accent/35">
        <div class="flex items-center gap-3">
          <CoverArt src={radio.seed.coverUrl} alt="" scale={4} class="size-11 shrink-0" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-accent">
              <Icon name="radio" size={12} />
              <span>Radio station</span>
            </div>
            <a
              href={`/${radio.seed.id}`}
              onclick={onClose}
              class="focus-ring mt-0.5 block truncate text-sm font-semibold text-ink-1 hover:underline"
            >
              Based on {radio.seed.title}
            </a>
            {#if radio.source !== 'vector'}
              <p class="mt-0.5 text-xs text-ink-3">
                Matching by style tags while audio analysis finishes.
              </p>
            {/if}
          </div>
        </div>

        <div class="mt-3 flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={savingMixtape}
            disabled={savingMixtape || player.queue.length === 0}
            onclick={() => void handleSaveAsMixtape()}
            class="min-h-10 flex-1 rounded-full"
          >
            <Icon name="mixtapes" size={15} />
            <span>Save as Mixtape</span>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onclick={stopRadio}
            class="min-h-10 rounded-full text-ink-2 hover:text-ink-1"
          >
            <span>Stop radio</span>
          </Button>
        </div>
      </div>
    {:else if currentTrack}
      <!-- Standard queue context card (contrasts clearly with Radio mode) -->
      <div class="flex items-center justify-between gap-3 rounded-[var(--radius-control)] bg-surface-1 px-3.5 py-3 ring-1 ring-inset ring-line">
        <div class="min-w-0">
          <div class="text-[11px] font-semibold uppercase tracking-wide text-ink-3">
            Queue
          </div>
          <div class="mt-0.5 truncate text-xs text-ink-2">
            {player.queueLabel ? `Playing from ${player.queueLabel}` : 'Playing list in order'}
          </div>
        </div>
        {#if currentTrack.public !== 0}
          <Button
            variant="secondary"
            size="sm"
            onclick={() => startRadio(currentTrack)}
            class="min-h-9 shrink-0 rounded-full !px-3"
          >
            <Icon name="radio" size={14} />
            <span>Start Radio</span>
          </Button>
        {/if}
      </div>
    {/if}

    {#if currentTrack}
      <div>
        <h3 class="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-3">Now playing</h3>
        <div class="flex items-center gap-3 rounded-[var(--radius-control)] bg-surface-1 px-2.5 py-2 ring-1 ring-inset ring-accent/35">
          <CoverArt src={currentTrack.coverUrl} alt="" scale={4} class="size-10 shrink-0" />
          <div class="min-w-0 flex-1">
            <div class="truncate text-sm font-medium text-accent">{currentTrack.title}</div>
            <div class="truncate text-xs text-ink-2">{currentTrack.artist || 'SMOL'}</div>
          </div>
        </div>
      </div>
    {/if}

    <div>
      <div class="mb-2 flex items-center justify-between">
        <h3 class="text-xs font-semibold uppercase tracking-wide text-ink-3">
          {isRadio ? 'Up next in radio' : 'Up next'}
        </h3>
        {#if radio?.loading || radio?.refilling}
          <span class="inline-flex items-center gap-1.5 text-xs text-ink-3">
            <Loader classNames="size-3.5" textColor="text-ink-2" />
            <span>Tuning…</span>
          </span>
        {/if}
      </div>

      {#if radio?.loading && upcoming.length === 0}
        <div class="space-y-2" aria-hidden="true">
          {#each Array.from({ length: 4 }) as _, idx (idx)}
            <div class="flex items-center gap-3 rounded-[var(--radius-control)] p-2">
              <div class="size-10 shrink-0 animate-pulse rounded-[var(--radius-media)] bg-surface-1"></div>
              <div class="min-w-0 flex-1 space-y-1.5">
                <div class="h-3.5 w-3/4 animate-pulse rounded bg-surface-1"></div>
                <div class="h-3 w-1/2 animate-pulse rounded bg-surface-1"></div>
              </div>
            </div>
          {/each}
        </div>
      {:else if upcoming.length > 0}
        <ul class="space-y-1">
          {#each upcoming as item, offset (`${item.key}-${offset}`)}
            {@const queueIndex = player.index + 1 + offset}
            <li class="group flex items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 hover:bg-white/5">
              <button
                type="button"
                onclick={() => jumpToQueueIndex(queueIndex)}
                class="focus-ring flex min-w-0 flex-1 items-center gap-3 rounded text-left"
              >
                <CoverArt src={item.coverUrl} alt="" scale={4} class="size-10 shrink-0" />
                <div class="min-w-0 flex-1">
                  <div class="truncate text-sm font-medium text-ink-1">{item.title}</div>
                  <div class="truncate text-xs text-ink-2">{item.artist || 'SMOL'}</div>
                </div>
              </button>
              <IconButton
                label={`Remove ${item.title} from Up Next`}
                onclick={() => removeFromQueue(queueIndex)}
                class="shrink-0 text-ink-3 hover:text-ink-1"
              >
                <Icon name="x" size={15} />
              </IconButton>
            </li>
          {/each}
        </ul>
      {:else if !radio?.loading}
        <div class="rounded-[var(--radius-control)] bg-surface-1 px-4 py-5 text-center ring-1 ring-inset ring-line">
          <p class="text-sm font-medium text-ink-1">
            {isRadio && radio?.exhausted
              ? "You've reached the edge of this station."
              : 'Nothing else queued.'}
          </p>
          {#if radio?.error}
            <p class="mt-1 text-xs text-ink-3">{radio.error}</p>
          {/if}
          {#if isRadio && radio?.exhausted && lastTrack && lastTrack.smolId !== radio.seed.id && lastTrack.public !== 0}
            <div class="mt-3 flex flex-wrap justify-center gap-2">
              <Button variant="secondary" size="sm" class="rounded-full" onclick={handleRadioFromLast}>
                <Icon name="radio" size={15} />
                <span>Radio from last song</span>
              </Button>
            </div>
          {/if}
        </div>
      {/if}
    </div>
  </div>
{/snippet}

{#if open && isDesktop}
  <aside
    aria-label="Up Next"
    data-up-next-drawer
    class="fixed right-0 top-[var(--topbar-h)] bottom-[72px] z-30 flex w-[380px] max-w-[92vw] flex-col border-l border-line-strong bg-surface-2/98 text-ink-1 shadow-2xl backdrop-blur-xl"
  >
    <div class="flex shrink-0 items-center justify-between gap-3 border-b border-line px-5 py-3">
      <h2 class="flex items-center gap-2 text-base font-semibold text-ink-1">
        {#if isRadio}
          <span class="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-accent ring-1 ring-inset ring-accent/35">
            <Icon name="radio" size={11} />
            <span>Radio</span>
          </span>
        {/if}
        <span>Up Next</span>
      </h2>
      <IconButton label="Close Up Next" onclick={onClose}>
        <Icon name="x" size={18} />
      </IconButton>
    </div>
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-4">
      {@render panelBody()}
    </div>
  </aside>
{:else}
  <Sheet
    open={open && !isDesktop}
    title={isRadio ? 'Radio · Up Next' : 'Up Next'}
    fullHeight
    maxWidth="md"
    {onClose}
  >
    {@render panelBody()}
  </Sheet>
{/if}
