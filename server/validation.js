// Request-body validation for the transcriptions API.
// Returns { value, errors }. `partial` = true for PUT/PATCH (every field optional).

export const ENGINES = ['gemini-live', 'web-speech', 'manual'];
const MAX_TEXT = 50_000;
const MAX_TITLE = 200;

export function validateTranscription(body, { partial = false } = {}) {
  const errors = [];
  const value = {};
  body = body && typeof body === 'object' ? body : {};

  if (body.text !== undefined || !partial) {
    if (typeof body.text !== 'string' || body.text.trim() === '') errors.push('text is required and must be a non-empty string');
    else if (body.text.length > MAX_TEXT) errors.push(`text must be at most ${MAX_TEXT} characters`);
    else value.text = body.text.trim();
  }

  if (body.title !== undefined && body.title !== null && body.title !== '') {
    if (typeof body.title !== 'string') errors.push('title must be a string');
    else if (body.title.trim().length > MAX_TITLE) errors.push(`title must be at most ${MAX_TITLE} characters`);
    else value.title = body.title.trim();
  } else if (!partial && value.text) {
    value.title = autoTitle(value.text);
  }

  if (body.language !== undefined) {
    if (typeof body.language !== 'string' || !/^[A-Za-z0-9,-]{2,40}$/.test(body.language)) errors.push('language must be a code like "auto", "hi-IN" or "en-IN"');
    else value.language = body.language;
  } else if (!partial) value.language = 'auto';

  if (body.engine !== undefined) {
    if (!ENGINES.includes(body.engine)) errors.push(`engine must be one of: ${ENGINES.join(', ')}`);
    else value.engine = body.engine;
  } else if (!partial) value.engine = 'manual';

  if (body.duration_seconds !== undefined) {
    const d = Number(body.duration_seconds);
    if (!Number.isInteger(d) || d < 0 || d > 86_400) errors.push('duration_seconds must be an integer between 0 and 86400');
    else value.duration_seconds = d;
  } else if (!partial) value.duration_seconds = 0;

  if (partial && Object.keys(value).length === 0 && errors.length === 0) {
    errors.push('provide at least one field to update: title, text, language, engine, duration_seconds');
  }
  return { value, errors };
}

/** First ~8 words of the transcript, used when the user does not give a title. */
export function autoTitle(text) {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const title = words.slice(0, 8).join(' ');
  return (words.length > 8 ? `${title}…` : title).slice(0, MAX_TITLE);
}

export function parseId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 && id <= 2_147_483_647 ? id : null;
}
