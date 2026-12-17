import type { ActionAlternative, WorkingModel } from '@rodeo/protocol';

export function alternativeLabel(option: ActionAlternative) {
  const medium = option.medium === 'software' ? 'Software' : 'Non-code';
  if (!option.impact) return medium;
  return medium + (option.impact === 'outcome' ? ' · Direct test' : ' · Measurement only');
}

export function PlanningAssumptions({ model }: { model: WorkingModel }) {
  return (
    <section className="ge-estimate" aria-label="Planning assumptions">
      <h5>Working assumption</h5>
      <p>{model.assumption}</p>
      {model.scenario && (
        <>
          <h5>Estimate · unverified</h5>
          <p>{model.scenario.calculation}</p>
        </>
      )}
      <h5>What would change the choice</h5>
      <p>{model.sensitivity}</p>
      {model.scenario && (
        <details>
          <summary>Source for this estimate</summary>
          <p>{model.scenario.basis}</p>
        </details>
      )}
    </section>
  );
}

export function ActionAlternatives({
  options,
  selected,
}: {
  options?: ActionAlternative[];
  selected?: string;
}) {
  if (!options?.length) return null;
  return (
    <details className="ac-options">
      <summary>Action options · {options.length}</summary>
      {options.map((a, i) => (
        <section key={a.name}>
          <small>
            {i + 1} · {alternativeLabel(a)}
            {a.name === selected && ' · Selected'}
          </small>
          <strong>{a.name.replace(/^\d+[.)]\s+/, '')}</strong>
          <p>{a.mechanism}</p>
          {a.ceiling && (
            <>
              <small>Goal ceiling</small>
              <p>{a.ceiling}</p>
            </>
          )}
          <small>First test</small>
          <p>{a.test}</p>
        </section>
      ))}
    </details>
  );
}
