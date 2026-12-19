import { postJson } from './api.js';

// Keep group traffic separate from the individual outbox and use POST so
// session tokens and group contents never appear in query strings.
export const listGroups = (sessionToken, opts) =>
  postJson({ action: 'group_list', sessionToken }, opts);

export const readGroup = (sessionToken, groupId, cursor, opts) =>
  postJson({ action: 'group_read', sessionToken, groupId, ...(cursor ? { cursor } : {}) }, opts);

export const readGroupSnapshot = (sessionToken, groupId, cursor, opts) =>
  postJson({ action: 'group_snapshot', sessionToken, groupId, ...(cursor ? { cursor } : {}) }, opts);

export const createGroup = (sessionToken, title, clientGroupId, opts) =>
  postJson({ action: 'group_create', sessionToken, title, clientGroupId }, { ...opts, retries: 0 });

export const deleteGroup = (sessionToken, groupId, opts) =>
  postJson({ action: 'group_delete', sessionToken, groupId }, { ...opts, retries: 0 });

export const sendGroup = (sessionToken, groupId, { clientMessageId, text, attachments }, opts) =>
  postJson({
    action: 'group_send', sessionToken, groupId, clientMessageId, text,
    attachments: (attachments || []).map(({ fileId }) => ({ fileId })),
  }, { ...opts, retries: 0 });

export const PARTICIPANTS = Object.freeze({ user: '藤原さん', muse: 'Muse', instinct: 'Instinct', duet: 'Duet' });

export const DELIVERY_LABEL = Object.freeze({
  pending: '送信待ち', sent: '返信待ち', receipt: '受付済み', reply: '返信あり・完了未確認',
  final: '回答済み', unknown: '送信結果未確認', failed: '送信失敗',
});

export const participantName = (key) => Object.hasOwn(PARTICIPANTS, key) ? PARTICIPANTS[key] : '送信者不明';
export const deliveryLabel = (key) => Object.hasOwn(DELIVERY_LABEL, key) ? DELIVERY_LABEL[key] : '状態未確認';

export function driveAttachmentHref(value) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    const fileId = '[A-Za-z0-9_-]+';
    const isDriveFile = url.origin === 'https://drive.google.com'
      && new RegExp('^/file/d/' + fileId + '/(?:view|preview)/?$').test(url.pathname);
    const isDriveImage = url.origin === 'https://lh3.googleusercontent.com'
      && new RegExp('^/d/' + fileId + '/?$').test(url.pathname);
    return isDriveFile || isDriveImage ? url.href : null;
  } catch {
    return null;
  }
}

// These are explicit server rejections before any new write. A rejection of
// a later check doesn't disprove an earlier ambiguous delivery.
const NOT_WRITTEN = new Set([
  'unauthorized', 'group chat is not configured', 'configured private group channel could not be verified',
  'group chat busy', 'group chats are only available in /ai', 'invalid group ID', 'invalid group title',
  'group not found', 'text is too long', 'text is empty', 'invalid attachments', 'invalid attachment',
  'too many attachments', 'too many videos', 'daily group message limit reached',
]);
export const definitelyNotWritten = (error) => NOT_WRITTEN.has(error?.message);
