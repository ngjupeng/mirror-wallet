import { Component, type ErrorInfo, type ReactNode } from "react";

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
  stack?: string;
}

/** A blank screen is the worst demo failure mode. Always show what broke. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[App] render failed:", error, info.componentStack);
    this.setState({ error, stack: info.componentStack ?? undefined });
  }

  render() {
    const { error, stack } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="mx-auto max-w-3xl p-8">
        <h1 className="text-sm font-medium text-red-400">
          {error.name}: {error.message}
        </h1>
        <pre className="mt-4 overflow-x-auto whitespace-pre-wrap rounded-lg border border-white/10 bg-black/40 p-4 text-[11px] leading-relaxed text-zinc-400">
          {error.stack}
          {stack}
        </pre>
      </div>
    );
  }
}
