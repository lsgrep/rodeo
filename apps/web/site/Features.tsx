import React from 'react';
import { Search, MessagesSquare, Workflow, CalendarClock, ListChecks, SlidersHorizontal } from 'lucide-react';

const features = [
  {
    icon: Search, name: 'Session search',
    description: 'Search local conversations across Claude Code, Codex, and Antigravity, including sessions you started outside Rodeo.',
    example: 'Search History for “checkout timeout” to find the run where you first traced a slow request.',
  },
  {
    icon: MessagesSquare, name: 'Agent handoffs',
    description: 'Attach a conversation with @run or a full pipeline with @pipeline. The next agent gets a snapshot of the context you choose.',
    example: 'Attach Claude’s investigation to a new Codex task and ask it to write a failing test. Later messages stay in the original session.',
  },
  {
    icon: Workflow, name: 'Automatic pipelines',
    description: 'Describe the job. Auto Architect reads your request and repository, then proposes stages and parallel tasks for you to review.',
    example: 'Ask for two independent fixes for a timeout and a final review comparing the results. Inspect the proposed stages before launching.',
  },
  {
    icon: CalendarClock, name: 'Routines',
    description: 'Schedule a prompt or command for a project. Choose the agent, trigger, and approval settings once.',
    example: 'Every weekday morning, have an agent summarize changes to the checkout service and flag risky commits.',
  },
  {
    icon: ListChecks, name: 'Saved checks',
    description: 'Save a repository command or product report. Run it on its own or alongside other project checks and keep a record of each result.',
    example: 'Save the checkout test command, then run it before and after a fix to compare the results.',
  },
  {
    icon: SlidersHorizontal, name: 'System Upgrades',
    description: 'Describe changes to projects, routines, checks, or shared rules in plain language. Preview the edits before applying them.',
    example: 'Ask Rodeo to move the morning review to 9 AM and add a checkout check. Review the proposed schedule and command together.',
  },
];

export function Features() {
  return (
    <section className="features" aria-labelledby="features-title">
      <h2 id="features-title">What else can Rodeo do?</h2>
      <div className="feature-grid">
        {features.map(({ icon: Icon, name, description, example }) => (
          <article key={name}>
            <h3><Icon size={20} aria-hidden="true" />{name}</h3>
            <p>{description}</p>
            <details>
              <summary>Example<span className="feature-name"> for {name}</span></summary>
              <p>{example}</p>
            </details>
          </article>
        ))}
      </div>
    </section>
  );
}
