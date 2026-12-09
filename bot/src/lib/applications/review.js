export const APPLICATION_REVIEW_ACTIONS = Object.freeze({
  accept: 'application-review:accept',
  reject: 'application-review:reject',
});

const REVIEW_LABELS = {
  accept: 'Accept',
  reject: 'Reject',
};

const REVIEW_STYLES = {
  accept: 'success',
  reject: 'danger',
};

/** Returns the review kind for a stored action id or a rendered custom id. */
export function reviewKind(actionId) {
  const value = String(actionId ?? '');
  if (value === APPLICATION_REVIEW_ACTIONS.accept || value.startsWith('applyok:')) {
    return 'accept';
  }
  if (value === APPLICATION_REVIEW_ACTIONS.reject || value.startsWith('applyno:')) {
    return 'reject';
  }
  return null;
}

/** True for the two built-in actions only available in application tickets. */
export function isApplicationReviewAction(actionId) {
  return (
    actionId === APPLICATION_REVIEW_ACTIONS.accept ||
    actionId === APPLICATION_REVIEW_ACTIONS.reject
  );
}

/** True for the interaction ids produced when a ticket is sent. */
export function isApplicationReviewCustomId(actionId) {
  return /^apply(ok|no):/.test(String(actionId ?? ''));
}

/** Default builder button for one of the review actions. */
export function reviewButton(kind) {
  return {
    label: REVIEW_LABELS[kind],
    style: REVIEW_STYLES[kind],
    emoji: '',
    actionId: APPLICATION_REVIEW_ACTIONS[kind],
    url: '',
    ephemeral: false,
  };
}

/** The custom id a review button gets once an application id is available. */
export function reviewCustomId(actionId, applicationId) {
  const kind = reviewKind(actionId);
  if (!kind || !applicationId) return actionId;
  return kind === 'accept' ? `applyok:${applicationId}` : `applyno:${applicationId}`;
}

/** Used while validating a saved builder message whose application id is not known yet. */
export function reviewPlaceholderCustomId(actionId) {
  const kind = reviewKind(actionId);
  if (!kind) return '';
  return `apply${kind === 'accept' ? 'ok' : 'no'}:preview`;
}

function collectButtons(part) {
  if (!part || part.mode === 'none') return [];
  if (part.mode === 'embed') {
    return Array.isArray(part.buttons) ? part.buttons : [];
  }

  const buttons = [];
  const walk = (nodes) => {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      if (node?.type === 'content' && node.button) buttons.push(node.button);
      if (node?.type === 'row' && Array.isArray(node.buttons)) buttons.push(...node.buttons);
      if (node?.type === 'container') walk(node.items);
    }
  };
  walk(part.nodes);
  return buttons;
}

/** Labels of the required review buttons that are not part of the message. */
export function missingApplicationReviewButtons(part) {
  const found = new Set();
  for (const button of collectButtons(part)) {
    const kind = reviewKind(button?.actionId);
    if (kind) found.add(kind);
  }
  return ['accept', 'reject']
    .filter((kind) => !found.has(kind))
    .map((kind) => REVIEW_LABELS[kind]);
}