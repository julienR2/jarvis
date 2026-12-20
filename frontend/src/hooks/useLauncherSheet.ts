import { useSearchParams } from 'react-router-dom'
import { IN_LAUNCHER } from '../api'
import { useIsDesktop } from './useIsDesktop'

/**
 * `?view=sheet`: the chat page inside the Jarvis Launcher's sheet
 * (docs/launcher.md, *Next: the bar and the sheet*) — its tabs and the tab
 * shown, no sidebar toggle and no composer: the launcher's native bar is the
 * composer. Only inside the launcher, on a phone; anywhere else the parameter
 * changes nothing.
 */
export function useLauncherSheet(): boolean {
  const [searchParams] = useSearchParams()
  const isDesktop = useIsDesktop()
  return IN_LAUNCHER && !isDesktop && searchParams.get('view') === 'sheet'
}
