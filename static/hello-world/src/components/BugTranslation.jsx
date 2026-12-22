/**
 * BugTranslation.jsx — v8.26.0: English version of a bug, under its Spanish description.
 *
 * The translation is made by AREX, the Rovo agent of Test Pulse: the button opens Rovo with the
 * request already written ("Traduce al inglés el bug KEY"), AREX reads the bug, translates it and
 * saves it on the bug (issue property). While Rovo works, this block asks Test Pulse every 5
 * seconds — only after the button was pressed, for at most 3 minutes — and shows the English text
 * as soon as it is saved. Nothing of the Spanish bug is changed.
 *
 * Rendered with `key={bugKey}` so its state starts clean for every bug.
 */
import React, { useEffect, useRef, useState } from 'react';
import { invoke, invalidateResolverCache } from '../utils/queryClient';
import { openArexChat, arexPrompts, arexOpenNotice } from '../utils/arex';

const POLL_MS = 5000;
const POLL_MAX = 36; // 36 × 5 s = 3 minutes

export default function BugTranslation({ bugKey, initial, addNotification, onFound }) {
  const [translation, setTranslation] = useState(initial || null);
  const [waiting, setWaiting] = useState(false);
  const timer = useRef(null);

  // The panel's details may arrive after this block was drawn: take their translation then.
  useEffect(() => { if (initial) setTranslation(initial); }, [initial]);
  // Stop asking when the panel closes or changes bug.
  useEffect(() => () => clearTimeout(timer.current), []);

  const poll = (left) => {
    timer.current = setTimeout(async () => {
      const res = await invoke('getBugTranslation', { issueKey: bugKey }).catch(() => null);
      if (res?.translation) {
        setTranslation(res.translation);
        setWaiting(false);
        // The bug details are cached: forget them so the next opening already brings the English.
        invalidateResolverCache('getBugFullDetails');
        if (onFound) onFound(res.translation);
        return;
      }
      if (left > 1) poll(left - 1);
      else setWaiting(false);
    }, POLL_MS);
  };

  const ask = async () => {
    const result = await openArexChat(arexPrompts.translateBug(bugKey));
    const notice = arexOpenNotice(result);
    if (notice) addNotification?.(notice);
    if (result === 'failed') return;
    clearTimeout(timer.current);
    setWaiting(true);
    poll(POLL_MAX);
  };

  if (!translation) {
    return (
      <div className="tp5-bugtr">
        <button type="button" className="tp5-btn tp5-btn--secondary tp5-btn--sm" onClick={ask} disabled={waiting}>
          {waiting ? 'Traduciendo con AREX…' : '🌐 Traducir al inglés'}
        </button>
      </div>
    );
  }
  return (
    <div className="tp5-bugtr" lang="en">
      <div className="tp5-bugtr__head">English</div>
      <div className="tp5-bugtr__summary">{translation.summary}</div>
      {translation.description && <div className="tp5-bugtr__body">{translation.description}</div>}
    </div>
  );
}
