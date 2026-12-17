import { agentNames, type ProblemReview } from '@rodeo/protocol';
import { ReadingText } from './ReadingView';
import { reviewExcerpt, reviewSteps } from './workPlanSummary';

export function WorkPlanReview({
  review,
  current,
  showNext,
}: {
  review: ProblemReview;
  current: boolean;
  showNext: boolean;
}) {
  const [lead, more] = reviewExcerpt(review.summary);
  const [first, ...rest] = reviewSteps(review.nextStep);
  return (
    <>
      <div className="problem-line">
        <h3>{current ? 'What the review found' : 'Previous review'}</h3>
        <small>
          {agentNames[review.reviewer ?? 'claude']} ·{' '}
          {new Date(review.reviewedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}
          {review.partial && ' · Partial evidence'}
        </small>
      </div>
      <div>
        <ReadingText text={lead} />
        {more && (
          <details>
            <summary>Read the rest of the review</summary>
            <ReadingText text={more} />
          </details>
        )}
      </div>
      {first && showNext && (
        <div className="work-recommendation">
          <h3>Reviewer’s suggested next step</h3>
          <ReadingText text={first} />
          {!!rest.length && (
            <details>
              <summary>
                Show {rest.length} more {rest.length === 1 ? 'step' : 'steps'}
              </summary>
              <ol start={2}>
                {rest.map((text, i) => (
                  <li key={i}>
                    <ReadingText text={text} />
                  </li>
                ))}
              </ol>
            </details>
          )}
        </div>
      )}
      {first && !showNext && (
        <details>
          <summary>Reviewer’s recommendation</summary>
          <ReadingText text={review.nextStep} />
        </details>
      )}
    </>
  );
}
