/**
 * The number on a chat's row. Two things can put one there, and they do not
 * mean the same: replies you have not read (news — the accent pill) and a
 * count its app set (`jarvis.setBadge`: state, like mail still to deal with —
 * the amber of "waiting for you"). With both, the unread pill is in front and
 * the app's peeks out behind it on the right, without its number: "and its
 * app has a count too", the number left to the app.
 */
export default function ChatBadge({ app, unread, small }: { app: number; unread: number; small?: boolean }) {
  if (app <= 0 && unread <= 0) return null
  const size = small ? 'min-w-[18px] h-[18px] px-1 text-[10.5px]' : 'min-w-[20px] h-5 px-1.5 text-[11px]'
  // Digits sit on the baseline with the descender's room under them, so a
  // centred line box draws them high: no line height, and that room given back on top.
  const pill = `flex items-center justify-center rounded-full font-medium leading-none tabular-nums pt-px text-white ${size}`
  if (unread <= 0) {
    return <span className={`${pill} shrink-0 bg-warning`} title={`${app} in its app`} data-testid='chat-badge'><span data-testid='chat-badge-app'>{app}</span></span>
  }
  const both = app > 0
  return (
    // The app's pill is the unread one's shape, shifted right behind it.
    <span className={`relative flex shrink-0 ${both ? 'mr-1.5' : ''}`} data-testid='chat-badge'>
      {both && (
        <span
          className='absolute inset-0 translate-x-1.5 rounded-full bg-warning'
          title={`${app} in its app`}
          data-testid='chat-badge-app'
        />
      )}
      <span
        className={`${pill} relative bg-accent ${both ? 'ring-2 ring-bg-alt' : ''}`}
        title={`${unread} unread`}
        data-testid='chat-badge-unread'
      >
        {unread}
      </span>
    </span>
  )
}
