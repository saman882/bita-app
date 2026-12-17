/** Basic stickers: sent as a normal text message `[[st:<emoji>]]`, drawn large without a bubble. */
export const STICKERS = ['👍','👌','👏','🙏','🤝','💪','🙌','✅','❌','⏰','☕','🔥','🎉','🥳','❤️','😍','😂','😅','😎','🤔','😴','😢','😡','🌹']
export const stickerOf = (body) => { const m = /^\[\[st:(.{1,8})\]\]$/.exec(body || ''); return m ? m[1] : null }

/** Short preview of the last message for the thread list (also used by the app-wide toast). */
export function previewOf(m) {
  if (!m) return 'هنوز پیامی نیست'
  if (m.deleted) return 'پیام حذف شد'
  const who = m.mine ? 'شما: ' : ''
  if (m.kind === 'voice') return `${who}🎤 پیام صوتی`
  if (m.kind === 'image') return `${who}🖼 تصویر`
  if (m.kind === 'file') return `${who}📎 ${m.file_name || 'فایل'}`
  const st = stickerOf(m.body)
  if (st) return `${who}${st} استیکر`
  return who + (m.body || '')
}
