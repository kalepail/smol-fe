<script lang="ts">
  import { tick } from 'svelte';
  import {
    captureSessionTicket,
    isSessionTicketCurrent,
    refreshSessionFromServer,
    setUserUsername,
    userState,
  } from '../../stores/user.svelte';
  import { resetBalance } from '../../stores/balance.svelte';
  import { notifyProfileUpdated, publishUsernameChanged } from '../../services/api/authEvents';
  import { updateUsername, UsernameUpdateError } from '../../services/api/account';
  import { toast } from '../../stores/toast.svelte';
  import {
    parseUsername,
    USERNAME_HINT,
    USERNAME_MAX_RAW_LENGTH,
    usernameProblem,
  } from '../../utils/username';
  import Button from '../ui/Button.svelte';
  import Skeleton from '../ui/Skeleton.svelte';

  let editing = $state(false);
  let draft = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);
  let touched = $state(false);
  let inputEl = $state<HTMLInputElement | null>(null);

  // Reset inline editor cleanly on sign-out or account switch.
  $effect(() => {
    userState.contractId;
    editing = false;
    saving = false;
    error = null;
    touched = false;
  });

  const currentName = $derived(userState.username);
  const hasName = $derived(Boolean(currentName));
  const currentIsLegacy = $derived(Boolean(currentName && !parseUsername(currentName).ok));
  const parsed = $derived(parseUsername(draft));
  const isUnchanged = $derived(parsed.ok && parsed.username === currentName);
  const inlineProblem = $derived(touched && draft.length > 0 ? usernameProblem(draft) : null);
  const canSave = $derived(!saving && parsed.ok && !isUnchanged);

  function startEdit() {
    draft = currentName ?? '';
    error = null;
    touched = false;
    editing = true;
    void tick().then(() => {
      inputEl?.focus();
      inputEl?.select();
    });
  }

  function cancelEdit() {
    if (saving) return;
    editing = false;
    error = null;
    touched = false;
  }

  async function handleSubmit(event: SubmitEvent) {
    event.preventDefault();
    touched = true;
    error = null;

    const result = parseUsername(draft);
    if (!result.ok) {
      error = usernameProblem(draft);
      return;
    }
    if (result.username === currentName) {
      editing = false;
      touched = false;
      return;
    }

    const ticket = captureSessionTicket();
    if (!ticket) return;
    const wasUnset = !currentName;

    saving = true;
    try {
      const response = await updateUsername(result.username, {
        expectedContractId: ticket.contractId,
        expectedKeyId: ticket.keyId,
      });
      if (!isSessionTicketCurrent(ticket)) {
        return;
      }
      if (response.contractId !== ticket.contractId || response.keyId !== ticket.keyId) {
        error = 'Your account session changed. Refreshing…';
        void refreshSessionFromServer(import.meta.env.PUBLIC_API_URL).then((changed) => {
          if (changed) resetBalance();
        });
        return;
      }
      setUserUsername(response.username);
      notifyProfileUpdated({ address: ticket.contractId, username: response.username });
      publishUsernameChanged(ticket.contractId, response.username);
      editing = false;
      touched = false;
      toast.success(wasUnset ? 'Display name saved.' : 'Display name updated.');
    } catch (err) {
      if (!isSessionTicketCurrent(ticket)) {
        return;
      }
      if (err instanceof UsernameUpdateError && err.status === 409 && err.code === 'SESSION_MISMATCH') {
        error = err.message;
        void refreshSessionFromServer(import.meta.env.PUBLIC_API_URL).then((changed) => {
          if (changed) resetBalance();
        });
        return;
      }
      error = err instanceof Error ? err.message : "Couldn't save your display name. Try again.";
    } finally {
      saving = false;
    }
  }
</script>

<div data-display-name-editor>
  {#if editing}
    <form class="space-y-2.5" onsubmit={handleSubmit}>
      <label class="block">
        <span class="text-xs text-ink-2">Display name</span>
        <input
          bind:this={inputEl}
          type="text"
          name="displayName"
          autocomplete="off"
          maxlength={USERNAME_MAX_RAW_LENGTH}
          bind:value={draft}
          oninput={() => {
            touched = true;
            if (error) error = null;
          }}
          onkeydown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              cancelEdit();
            }
          }}
          placeholder="Pick a display name"
          disabled={saving}
          aria-invalid={Boolean(error || inlineProblem) || undefined}
          class="input-ring mt-1.5 min-h-11 w-full rounded-[var(--radius-control)] bg-canvas px-3 py-2 text-base text-ink-1 ring-1 ring-inset ring-line-strong placeholder:text-ink-3"
        />
      </label>

      {#if error}
        <p role="alert" class="text-xs leading-relaxed text-danger">{error}</p>
      {:else if inlineProblem}
        <p role="alert" class="text-xs leading-relaxed text-danger">{inlineProblem}</p>
      {:else if currentIsLegacy}
        <p class="text-xs leading-relaxed text-ink-2">
          New names use 2 to 32 letters, numbers, spaces, dots, dashes or underscores. You won't be able to switch back to your current name.
        </p>
      {:else}
        <p class="text-xs leading-relaxed text-ink-3">{USERNAME_HINT}</p>
      {/if}

      <div class="flex items-center gap-2">
        <Button type="submit" variant="primary" size="sm" class="min-h-11" loading={saving} disabled={!canSave}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        <Button type="button" variant="ghost" size="sm" class="min-h-11" disabled={saving} onclick={cancelEdit}>
          Cancel
        </Button>
      </div>
    </form>
  {:else if hasName}
    <div class="flex items-center justify-between gap-2">
      <div class="min-w-0">
        <p class="text-xs text-ink-2">Display name</p>
        <p data-display-name class="mt-0.5 truncate text-sm font-semibold text-ink-1">
          {currentName}
        </p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        class="min-h-11 shrink-0"
        title="Edit display name"
        onclick={startEdit}
      >
        <span>Edit</span>
      </Button>
    </div>
  {:else if userState.usernameStatus === 'loading'}
    <div class="flex items-center justify-between gap-2">
      <div class="min-w-0">
        <p class="text-xs text-ink-2">Display name</p>
        <Skeleton variant="line" class="mt-1.5 w-28" />
      </div>
    </div>
  {:else if userState.usernameStatus === 'error'}
    <div class="flex items-center justify-between gap-2">
      <div class="min-w-0">
        <p class="text-xs text-ink-2">Display name</p>
        <p data-display-name class="mt-0.5 text-sm text-ink-3">Unavailable</p>
      </div>
      <Button
        variant="ghost"
        size="sm"
        class="min-h-11 shrink-0"
        onclick={() => void refreshSessionFromServer(import.meta.env.PUBLIC_API_URL)}
      >
        <span>Retry</span>
      </Button>
    </div>
  {:else}
    <div class="flex items-center justify-between gap-3">
      <div class="min-w-0">
        <p class="text-xs text-ink-2">Display name</p>
        <p data-display-name class="mt-0.5 text-sm text-ink-3">Not set</p>
        <p class="mt-0.5 text-xs leading-relaxed text-ink-2">
          Shown on your songs and mixtapes instead of your wallet address.
        </p>
      </div>
      <Button
        variant="secondary"
        size="sm"
        class="min-h-11 shrink-0"
        onclick={startEdit}
      >
        <span>Set name</span>
      </Button>
    </div>
  {/if}
</div>
