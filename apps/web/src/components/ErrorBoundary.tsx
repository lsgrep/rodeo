import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { isChunkLoadError } from '../chunkRecovery';
import { uiText } from '../workspaceText';
import { Button } from './ui/button';

export interface ErrorBoundaryProps {
  children: ReactNode;
  resetKey?: string | number;
  fallback?: ReactNode;
  compact?: boolean;
  onReload?: () => void;
}

interface ErrorBoundaryState {
  error: Error | null;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error ?? 'Unknown error')),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[Rodeo] View render error:', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private handleReset = () => {
    this.setState({ error: null });
  };

  private handleReload = () => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (this.props.fallback !== undefined) return this.props.fallback;

    const staleChunk = isChunkLoadError(error);
    const title = staleChunk
      ? uiText('Workspace updated')
      : uiText('Something went wrong');
    const description = staleChunk
      ? uiText('A newer version of Rodeo was deployed while this tab was open. Reload to load the updated view.')
      : uiText('This view hit an unexpected error.');

    return (
      <div
        className={this.props.compact ? 'error-boundary error-boundary-compact' : 'error-boundary'}
        role="alert"
      >
        <div className="error-boundary-card">
          <div className="error-boundary-head">
            <AlertTriangle size={16} className="error-boundary-icon" aria-hidden="true" />
            <h2 className="error-boundary-title">{title}</h2>
          </div>
          <p className="error-boundary-desc">{description}</p>
          {!staleChunk && error.message && (
            <pre className="error-boundary-detail">{error.message}</pre>
          )}
          <div className="error-boundary-actions">
            <Button variant="default" size="sm" onClick={this.handleReload}>
              <RefreshCw size={13} aria-hidden="true" />
              {uiText('Reload page')}
            </Button>
            {!staleChunk && (
              <Button variant="outline" size="sm" onClick={this.handleReset}>
                {uiText('Try again')}
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
