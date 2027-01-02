import { useLayoutEffect, type ComponentProps, type RefObject } from 'react';
import { Textarea } from './ui/textarea';

type Props = Omit<ComponentProps<'textarea'>, 'ref' | 'value'> & {
  input: RefObject<HTMLTextAreaElement | null>;
  value: string;
  chat?: boolean;
  submitOnEnter?: boolean;
  onSend(): void;
};

// The guest bundle shares the editor without importing project references,
// attachments, local drafts or the authenticated dashboard API.
export function PromptInput({
  input,
  value,
  chat = true,
  submitOnEnter = true,
  disabled,
  onKeyDown,
  onSend,
  ...props
}: Props) {
  useLayoutEffect(() => {
    const el = input.current;
    if (!chat || !el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
    el.style.overflowY = el.scrollHeight > el.clientHeight ? 'auto' : 'hidden';
  }, [input, chat, value]);

  return (
    <Textarea
      {...props}
      ref={input}
      value={value}
      rows={chat ? 1 : 3}
      disabled={disabled && !chat}
      readOnly={disabled && chat}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        onKeyDown?.(e);
        if (e.defaultPrevented || e.key !== 'Enter') return;
        if (submitOnEnter ? !e.shiftKey : e.metaKey || e.ctrlKey) {
          e.preventDefault();
          if (!disabled) onSend();
        }
      }}
    />
  );
}
