import React from 'react';

const demos = [
  ['pipelines', 'Pipelines', 'Compare independent reviews from Claude Code, Codex, and Antigravity side by side.'],
  ['inbox', 'Inbox', 'Write a task, choose an agent, and give it an isolated Git worktree.'],
  ['diffs', 'Diffs', 'Follow the run transcript, then inspect the patch file by file.'],
];

export function Tour() {
  return (
    <section className="tour" aria-label="Workspace demos">
      <div className="tour-switch">
        {demos.map(([id, label, description], i) => (
          <button key={id} type="button" aria-pressed={i === 0}
            data-video={'/demos/' + id + '.mp4'} data-description={description}>
            {label}
          </button>
        ))}
      </div>
      <video controls muted playsInline loop preload="metadata" poster="/demos/preview.jpg"
        aria-describedby="tour-description" aria-label="Pipelines demo" src="/demos/pipelines.mp4" />
      <p id="tour-description" aria-live="polite">{demos[0][2]}</p>
    </section>
  );
}
