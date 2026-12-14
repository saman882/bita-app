/** Short preview of the last message for the thread list (also used by the app-wide toast). */
export function previewOf(m) {
  if (!m) return 'هنوز پیامی نیست'
  if (m.deleted) return 'پیام حذف شد'
  const who = m.mine ? 'شما: ' : ''
  if (m.kind === 'voice') return `${who}🎤 پیام صوتی`
  if (m.kind === 'image') return `${who}🖼 تصویر`
  if (m.kind === 'file') return `${who}📎 ${m.file_name || 'فایل'}`
  return who + (m.body || '')
}
