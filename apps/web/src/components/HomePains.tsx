import React from 'react';
import { ArrowRight, Smartphone } from 'lucide-react';
import { useHomeText } from '../homeLocales/context';
import { demoShot, sitePaths } from '../siteLinks';

/** Everyday pains of running agents by hand, each beside what answers it. */
export function Pains({ origin }: { origin: string }) {
  const t = useHomeText();
  const rows = [
    { pain: t.painTabs, answer: t.painTabsAnswer, href: '#tour', link: t.painTabsLink },
    { pain: t.painLaptop, answer: t.painLaptopAnswer, href: '#horizon', link: t.painLaptopLink },
    { pain: t.painDiffs, answer: t.painDiffsAnswer, href: origin + sitePaths.goal, link: t.goalGuide },
    { pain: t.painLimits, answer: t.painLimitsAnswer, href: origin + sitePaths.handoff, link: t.handoff },
    { pain: t.painWorktrees, answer: t.painWorktreesAnswer },
  ];

  return (
    <section id="pains" className="home-section pain-section" aria-labelledby="pains-title">
      <div className="pain-head">
        <div className="section-header">
          <span className="section-kicker">{t.painKicker}</span>
          <h2 id="pains-title">{t.painTitle}</h2>
        </div>
        <figure className="pain-proof">
          {/* Lazy, so the tour's opening shot stays the only preloaded image. */}
          <img src={demoShot('ios-activity')} width={1116} height={404} alt={t.painProofAlt} loading="lazy" />
          <figcaption>
            <span>
              <Smartphone size={13} aria-hidden="true" />
              <span>
                <a href={origin + sitePaths.ios}>{t.painProofApp}</a> · {t.painProofPlace}
              </span>
            </span>
            <span className="feature-tag">{t.painProofSoon}</span>
          </figcaption>
        </figure>
      </div>
      <div>
        <div className="pain-cols" aria-hidden="true">
          <span />
          <span>{t.painToday}</span>
          <span>{t.painRodeo}</span>
        </div>
        <ol className="pain-list">
          {rows.map(({ pain, answer, href, link }, index) => (
            <li key={pain} className="pain-row">
              <span className="philosophy-num">0{index + 1}</span>
              <h3>{pain}</h3>
              <div className="pain-answer">
                <p>{answer}</p>
                {href && (
                  <a className="workflow-guide" href={href}>
                    {link} <ArrowRight size={15} aria-hidden="true" />
                  </a>
                )}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
