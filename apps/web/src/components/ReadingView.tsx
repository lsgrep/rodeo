import { uiText } from '../workspaceText';
import { BookOpen, Columns2 } from 'lucide-react';
import { Button } from './ui/button';

export function ReadingToggle({
  reading,
  onChange,
}: {
  reading: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <Button size="sm" variant="outline" onClick={() => onChange(!reading)}>
      {reading ? <Columns2 /> : <BookOpen />}
      {reading ? uiText('Split view') : uiText('Reading view')}
    </Button>
  );
}

// Break up dense, single-paragraph agent output without rewriting the saved text.
// Respect existing line breaks and keep short observations together.
const sentences = new Intl.Segmenter(undefined, { granularity: 'sentence' });
export function ReadingText({ text }: { text: string }) {
  if (text.length < 500 || text.includes('\n')) return <p className="reading-text">{text}</p>;
  const parts: string[] = [];
  let start = 0;
  for (const { index } of sentences.segment(text)) {
    if (index - start >= 280 && text.length - index >= 140) {
      parts.push(text.slice(start, index));
      start = index;
    }
  }
  parts.push(text.slice(start));
  return (
    <>
      {parts.map((part, i) => (
        <p className="reading-text" key={i}>
          {part}
        </p>
      ))}
    </>
  );
}
