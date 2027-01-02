import React, { useMemo } from 'react';
import { parse, parseFragment, serialize, type DefaultTreeAdapterMap } from 'parse5';
import { uiText } from '../workspaceText';

// srcdoc resolves relative paths against the workspace. Apply the policy before
// any file content, including CSS, and never give the frame the app's origin.
const policy = "default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data:";
const metadata = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">' +
  '<meta name="referrer" content="no-referrer">';
const omit = new Set(['base', 'link', 'script', 'iframe', 'frame', 'object', 'embed']);

// Parse without a browser document so even resource hints are inert. The
// sandbox and CSP block active content, but links could still navigate the frame.
function preparePreview(parent: DefaultTreeAdapterMap['parentNode']) {
  parent.childNodes = parent.childNodes.filter(node => {
    if (!('tagName' in node)) return true;
    if (omit.has(node.tagName)) return false;
    if (node.tagName === 'meta' && node.attrs.some(a =>
      a.name === 'http-equiv' || (a.name === 'name' && a.value.toLowerCase() === 'referrer')
    )) return false;
    node.attrs = node.attrs.filter(({ name, value }) =>
      !name.startsWith('on') && name !== 'ping' &&
      !(name === 'src' && !/^data:/i.test(value.trimStart())) &&
      !(name === 'href' && (node.tagName === 'a' || node.tagName === 'area'))
    );
    preparePreview('content' in node ? node.content : node);
    if (node.tagName === 'head') node.childNodes.unshift(...parseFragment(metadata).childNodes);
    return true;
  });
}

function previewDocument(content: string) {
  try {
    const options = { scriptingEnabled: false };
    const doc = parse('<!doctype html>' + content, options);
    preparePreview(doc);
    return serialize(doc, options);
  } catch {
    // Extremely deep documents can exceed the serializer's recursion limit.
    return undefined;
  }
}

export default function HtmlFrame({ content }: { content: string }) {
  const srcDoc = useMemo(() => previewDocument(content), [content]);
  if (!srcDoc) return <p role="alert" className="file-notice">{uiText('Could not prepare a preview.')}</p>;
  return (
    <iframe
      className="html-frame"
      data-theme="daylight"
      title={uiText('HTML preview')}
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={srcDoc}
    />
  );
}
