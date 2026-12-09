import { text } from '../../shared/text.js';
import {
  APPLICATION_MODAL_COMPONENT_TYPES,
  MAX_CHECKBOX_OPTIONS,
  MAX_DESCRIPTION_LENGTH,
  MAX_LABEL_LENGTH,
  MAX_MODAL_COMPONENTS,
  MAX_OPTION_DESCRIPTION_LENGTH,
  MAX_OPTION_LABEL_LENGTH,
  MAX_OPTION_VALUE_LENGTH,
  MAX_PLACEHOLDER_LENGTH,
  MAX_RADIO_OPTIONS,
  MAX_SELECT_OPTIONS,
  MAX_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
} from './constants.js';
import {
  addAtLeastOneField,
  addAtLeastOneInput,
  applicationFormMustBeAnObject,
  everyFormFieldNeedsALabel,
  everySelectOptionNeedsALabel,
  selectOptionValuesMustBeUnique,
} from '../messages.js';

export function integer(value, fallback, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number)) return fallback;
  return Math.min(max, Math.max(min, number));
}

export function boolean(value, fallback = false) {
  return value === undefined ? fallback : Boolean(value);
}

export function normalizeOption(value) {
  const label = text(value?.label, MAX_OPTION_LABEL_LENGTH);
  if (!label) throw new Error(everySelectOptionNeedsALabel);
  const optionValue = text(value?.value, MAX_OPTION_VALUE_LENGTH) || label;
  const description = text(value?.description, MAX_OPTION_DESCRIPTION_LENGTH);
  return description ? { label, value: optionValue, description } : { label, value: optionValue };
}

export function normalizeOptions(value, max, minimum = 1) {
  const options = (Array.isArray(value) ? value : []).map(normalizeOption);
  if (options.length < minimum) {
    throw new Error(
      `Add at least ${minimum} option${minimum === 1 ? '' : 's'} to this field.`,
    );
  }
  if (options.length > max) {
    throw new Error(`A field can have at most ${max} options.`);
  }
  const seen = new Set();
  for (const option of options) {
    if (seen.has(option.value)) throw new Error(selectOptionValuesMustBeUnique);
    seen.add(option.value);
  }
  return options;
}

export function normalizeLabeled(entry) {
  const label = text(entry?.label, MAX_LABEL_LENGTH);
  if (!label) throw new Error(everyFormFieldNeedsALabel);
  const description = text(entry?.description, MAX_DESCRIPTION_LENGTH);
  return description ? { label, description } : { label };
}

export function normalizeComponent(value, index) {
  const type = String(value?.type ?? '');
  if (!APPLICATION_MODAL_COMPONENT_TYPES.includes(type)) {
    throw new Error(`Form field ${index + 1} has an unknown type.`);
  }

  if (type === 'textDisplay') {
    const content = text(value?.content, MAX_TEXT_LENGTH);
    if (!content) throw new Error(`Text block ${index + 1} must not be empty.`);
    return { type, content };
  }

  const base = { type, ...normalizeLabeled(value) };

  if (type === 'textInput') {
    const style = value?.style === 'paragraph' ? 'paragraph' : 'short';
    const maxLength = integer(value?.maxLength, style === 'paragraph' ? 2000 : 400, 1, MAX_TEXT_LENGTH);
    const minLength = integer(value?.minLength, 0, 0, maxLength);
    const placeholder = text(value?.placeholder, MAX_DESCRIPTION_LENGTH);
    return {
      ...base,
      style,
      minLength: Math.min(minLength, maxLength),
      maxLength,
      placeholder,
      required: boolean(value?.required, true),
    };
  }

  if (type === 'stringSelect') {
    const options = normalizeOptions(value?.options, MAX_SELECT_OPTIONS);
    const maxValues = integer(value?.maxValues, 1, 1, options.length);
    const required = boolean(value?.required, true);
    const minValues = required
      ? integer(value?.minValues, 1, 1, maxValues)
      : integer(value?.minValues, 0, 0, maxValues);
    const placeholder = text(value?.placeholder, MAX_PLACEHOLDER_LENGTH);
    return {
      ...base,
      options,
      minValues,
      maxValues,
      placeholder,
      required,
    };
  }

  if (
    type === 'userSelect' ||
    type === 'roleSelect' ||
    type === 'mentionableSelect' ||
    type === 'channelSelect'
  ) {
    const maxValues = integer(value?.maxValues, 1, 1, 25);
    const required = boolean(value?.required, true);
    const minValues = required
      ? integer(value?.minValues, 1, 1, maxValues)
      : integer(value?.minValues, 0, 0, maxValues);
    const placeholder = text(value?.placeholder, MAX_PLACEHOLDER_LENGTH);
    return {
      ...base,
      minValues,
      maxValues,
      placeholder,
      required,
    };
  }

  if (type === 'fileUpload') {
    const maxValues = integer(value?.maxValues, 1, 1, 10);
    const required = boolean(value?.required, true);
    const minValues = required
      ? integer(value?.minValues, 1, 1, maxValues)
      : integer(value?.minValues, 0, 0, maxValues);
    return {
      ...base,
      minValues,
      maxValues,
      required,
    };
  }

  if (type === 'radioGroup') {
    return {
      ...base,
      options: normalizeOptions(value?.options, MAX_RADIO_OPTIONS, 2),
      required: boolean(value?.required, true),
    };
  }

  if (type === 'checkboxGroup') {
    const options = normalizeOptions(value?.options, MAX_CHECKBOX_OPTIONS);
    const maxValues = integer(value?.maxValues, options.length, 1, options.length);
    const required = boolean(value?.required, false);
    const minValues = required
      ? integer(value?.minValues, 1, 1, maxValues)
      : integer(value?.minValues, 0, 0, maxValues);
    return {
      ...base,
      options,
      minValues,
      maxValues,
      required,
    };
  }

  return {
    ...base,
    defaultValue: boolean(value?.defaultValue, false),
  };
}

export function legacyQuestionModal(questions) {
  const components = (Array.isArray(questions) ? questions : [])
    .map((question) => text(question, MAX_LABEL_LENGTH))
    .filter(Boolean)
    .map((question) => ({
      type: 'textInput',
      label: question,
      style: 'short',
      minLength: 0,
      maxLength: 400,
      placeholder: '',
      required: true,
    }));

  components.push({
    type: 'textInput',
    label: 'Application text',
    style: 'paragraph',
    minLength: 0,
    maxLength: 2000,
    placeholder: '',
    required: true,
  });

  return { title: '', components: components.slice(0, MAX_MODAL_COMPONENTS) };
}

/** The form used when a rule has no custom modal yet, built from its questions. */
export function defaultApplicationModal(questions = []) {
  return legacyQuestionModal(questions);
}

/**
 * Validates the dashboard's modal configuration. The dashboard stores labels
 * and options; Discord custom ids are generated when the modal is shown.
 */
export function normalizeApplicationModal(value, questions = []) {
  if (value === undefined || value === null) return defaultApplicationModal(questions);
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(applicationFormMustBeAnObject);
  }

  const rawComponents = Array.isArray(value.components) ? value.components : [];
  if (!rawComponents.length) {
    throw new Error(addAtLeastOneField);
  }
  if (rawComponents.length > MAX_MODAL_COMPONENTS) {
    throw new Error(`A Discord modal can have at most ${MAX_MODAL_COMPONENTS} components.`);
  }

  const components = rawComponents.map(normalizeComponent);
  if (!components.some((component) => component.type !== 'textDisplay')) {
    throw new Error(addAtLeastOneInput);
  }

  return {
    title: text(value.title, MAX_TITLE_LENGTH),
    components,
  };
}
