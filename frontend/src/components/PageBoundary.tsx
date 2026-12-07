import { Component, type ErrorInfo, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import { Button } from './ui/button'

type Props = { children: ReactNode; resetKey: string }
type State = { error: Error | null }

/** A failed page download after a new release, rather than a bug in the page. */
const isChunkError = (e: Error) => /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Loading chunk/i.test(e.message)

/**
 * Keeps one broken page from blanking the whole app: the sidebar and top bar stay, the page area
 * shows what happened. Navigating elsewhere (a new resetKey) clears the error.
 */
export class PageBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page crashed', error, info.componentStack)
  }

  componentDidUpdate(prev: Props) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) this.setState({ error: null })
  }

  render() {
    const { error } = this.state
    if (!error) return this.props.children
    const update = isChunkError(error)
    return (
      <div role="alert" className="mx-auto mt-10 max-w-md rounded-panel border border-card-line bg-surface p-6 text-center shadow-panel">
        <h2 className="text-lg font-extrabold">{update ? 'A new version is available' : 'This page could not be shown'}</h2>
        <p className="mt-1 text-[13.5px] text-dim">{update ? 'The app was updated. Reload to get the latest version.' : 'Something went wrong on this page. Reloading usually fixes it; other pages still work.'}</p>
        <Button className="mt-4" onClick={() => window.location.reload()}><RefreshCw className="h-4 w-4" /> Reload</Button>
      </div>
    )
  }
}
