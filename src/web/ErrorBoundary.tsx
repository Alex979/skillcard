import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * Top-level crash guard. Without it, any throw during render unmounts the whole
 * tree and leaves a blank page — which is exactly how a
 * `crypto.randomUUID()`-on-plain-HTTP failure presented itself on mobile.
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[skillcard] unhandled error", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    // A flex child of `#root` rather than a framed view: the crash screen lands
    // on the bare desk, and takes whatever height is left.
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col justify-center gap-4 px-5 py-10">
        <div className="panel flex flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="text-xl font-semibold">Something broke</h1>
            <p className="text-sm text-muted">
              The app hit an unexpected error and stopped rendering. The details
              below usually say why.
            </p>
          </div>

          <pre className="max-h-64 overflow-auto rounded-lg border border-border bg-surface-alt p-3 font-mono text-[12px] leading-relaxed whitespace-pre-wrap text-danger">
            {error.message}
            {error.stack ? `\n\n${error.stack}` : ""}
          </pre>

          <div className="flex flex-wrap gap-2">
            <button
              className="btn btn-primary"
              onClick={() => this.setState({ error: null })}
            >
              Try again
            </button>
            <button
              className="btn btn-ghost"
              onClick={() => window.location.reload()}
            >
              Reload page
            </button>
          </div>
        </div>
      </main>
    );
  }
}
