import { COMMAND_REASONS, commandScope, sameCommandScope } from './registry.js';

function notSaved(message, code = 'SAVE_NOT_APPLIED') {
  return { ok: false, code, message };
}

/**
 * Both explicit editor confirmation and the global Save command reach write().
 * confirmEditor() returns a validated request, or {ok:false,message} while the
 * editor is invalid or requires another confirmation. It may own preview UI.
 */
export function createSaveController({
  getContext,
  confirmEditor = () => null,
  write,
  makeMutationId = () => globalThis.crypto.randomUUID(),
  onState = () => {},
  onFeedback = () => {},
  onConflict = () => {},
}) {
  const initial = getContext();
  let scope = commandScope(initial);
  let state = { phase: 'saved', revision: initial.revision };
  let inFlight;
  let failedRequest;

  function update(next) {
    state = next;
    onState(next);
  }

  function reset(context = getContext()) {
    if (inFlight && sameCommandScope(scope, context)) return false;
    scope = commandScope(context);
    failedRequest = undefined;
    inFlight = undefined;
    update({ phase: 'saved', revision: context.revision });
    return true;
  }

  function writable(context) {
    if (!context.sessionId || !context.mapId || !context.versionId) return COMMAND_REASONS.noMap;
    if (context.status === 'published') return COMMAND_REASONS.readOnly;
    if (context.status === 'discarded') return COMMAND_REASONS.frozen;
    if (context.readOnly) return COMMAND_REASONS.readOnlyFile;
    return '';
  }

  function begin(makeRequest) {
    const context = getContext();
    if (!sameCommandScope(scope, context)) reset(context);
    const reason = writable(context);
    if (reason) {
      onFeedback(reason);
      return Promise.resolve(notSaved(reason, 'READ_ONLY'));
    }
    if (inFlight) return inFlight;
    if (state.phase === 'conflict') {
      onFeedback(COMMAND_REASONS.conflict);
      return Promise.resolve(notSaved(COMMAND_REASONS.conflict, 'REVISION_CONFLICT'));
    }
    if (!failedRequest && !makeRequest) {
      onFeedback(`当前草稿已保存 · 修订 ${context.revision}`);
      return Promise.resolve({ ok: true, value: { revision: context.revision }, alreadySaved: true });
    }

    const startedScope = scope;
    const current = () => inFlight === operation && sameCommandScope(startedScope, getContext());
    const operation = Promise.resolve().then(async () => {
      if (!current()) return notSaved(COMMAND_REASONS.stale, 'SESSION_EXPIRED');
      let request = failedRequest;
      let result;
      try {
        if (!request) {
          const payload = await makeRequest(context);
          if (!current()) return notSaved(COMMAND_REASONS.stale, 'SESSION_EXPIRED');
          if (!payload || payload.ok === false) {
            const feedback = payload?.message;
            update({ phase: 'saved', revision: context.revision });
            if (feedback) onFeedback(feedback);
            return payload ?? notSaved('请先完成当前编辑。');
          }
          request = structuredClone({
            ...payload,
            ...startedScope,
            expectedRevision: payload.expectedRevision ?? context.revision,
            mutationId: payload.mutationId ?? makeMutationId(),
          });
        }
        if (!current()) return notSaved(COMMAND_REASONS.stale, 'SESSION_EXPIRED');
        // The captured request survives transport errors and remains unchanged on retry.
        result = await write(structuredClone(request));
      } catch (error) {
        result = notSaved(error?.message || '保存草稿失败。', error?.code ?? 'IO_ERROR');
      }

      if (!current()) return notSaved(COMMAND_REASONS.stale, 'SESSION_EXPIRED');
      if (result?.ok === true) {
        failedRequest = undefined;
        const revision = result.value?.revision ?? result.revision ?? getContext().revision;
        update({ phase: 'saved', revision });
        onFeedback(`草稿已保存 · 修订 ${revision}`, result);
      } else if (result?.code === 'REVISION_CONFLICT' || result?.code === 'PREVIEW_STALE') {
        failedRequest = undefined;
        update({ phase: 'conflict', revision: context.revision, result });
        onConflict(result, request);
        onFeedback(COMMAND_REASONS.conflict, result);
      } else {
        failedRequest = request;
        result ??= notSaved('保存草稿失败。', 'IO_ERROR');
        const phase = failedRequest ? 'saveFailed' : 'saved';
        update({ phase, revision: context.revision, result });
        onFeedback(result.message || '保存草稿失败，请重试。', result);
      }
      return result;
    }).finally(() => {
      if (inFlight !== operation) return;
      inFlight = undefined;
      const latest = getContext();
      if (!sameCommandScope(startedScope, latest)) reset(latest);
    });
    inFlight = operation;
    update({ phase: 'submitting', revision: context.revision });
    return inFlight;
  }

  return {
    get state() { return state; },
    save() {
      const { editor } = getContext();
      return begin(editor ? context => confirmEditor(editor, context) : null);
    },
    submit(request) {
      return begin(() => request);
    },
    reset,
  };
}
