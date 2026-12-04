<script lang="ts">
  interface Props {
    coverUrls: (string | null)[];
    alt?: string;
    class?: string;
  }

  let { coverUrls, alt = '', class: className = '' }: Props = $props();

  const tiles = $derived(
    [...new Set(coverUrls.filter((url): url is string => Boolean(url)))]
      .slice(0, 4)
      .map((url) => (url.includes('?') ? url : `${url}?scale=4`))
  );
</script>

<div
  class={`relative aspect-square overflow-hidden rounded-[var(--radius-media)] bg-surface-1 ring-1 ring-inset ring-white/10 ${className}`}
>
  <div class="grid h-full w-full grid-cols-2 grid-rows-2 gap-px bg-canvas">
    {#each { length: 4 } as _, i}
      {#if tiles[i]}
        <img
          src={tiles[i]}
          alt={i === 0 ? alt : ''}
          loading="lazy"
          decoding="async"
          class="h-full w-full object-cover pixelated"
        />
      {:else}
        <div class="grid place-items-center bg-surface-2 text-ink-3" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="currentColor" class="w-1/3 max-w-6">
            <path d="M10 5v11.2a4 4 0 1 0 2 3.5V9l8-2V2z" />
          </svg>
        </div>
      {/if}
    {/each}
  </div>
</div>
