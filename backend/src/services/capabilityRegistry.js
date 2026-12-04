/**
 * Generalized Capability Registry for Naviq (Phase 4–5).
 * Explicitly models supported browser/inspection capabilities vs unsupported
 * extraction/analysis capabilities so planners and completeness checks never
 * fabricate unsupported actions or falsely mark achievable plans incomplete.
 */

export const SUPPORTED_CAPABILITIES = Object.freeze({
  NAVIGATION: 'NAVIGATION',
  DOM_INSPECTION: 'DOM_INSPECTION',
  CLICKING: 'CLICKING',
  TYPING: 'TYPING',
  SCROLLING: 'SCROLLING',
  READING_VISIBLE_CONTENT: 'READING_VISIBLE_CONTENT',
});

export const UNSUPPORTED_CAPABILITIES = Object.freeze({
  STRUCTURED_INFO_EXTRACTION: 'STRUCTURED_INFO_EXTRACTION',
  DATA_COMPARISON: 'DATA_COMPARISON',
  SUMMARIZATION: 'SUMMARIZATION',
  RECOMMENDATION: 'RECOMMENDATION',
});

const EXTRACTION_PATTERN = /\b(extract|parse|scrape|copy|syntax|code\s+example|simple\s+example)\b/i;
const COMPARISON_PATTERN = /\b(compare|comparison|versus|vs\.?)\b/i;
const SUMMARIZATION_PATTERN = /\b(summarize|summary|overview|tl;dr)\b/i;
const RECOMMENDATION_PATTERN = /\b(recommend|best\s+value|which\s+is\s+better)\b/i;

const EXTRACTION_ENTITY_NAME_PATTERN =
  /^(information|info|extract|extracted|output|requested_info|information_target|target_information|data_to_extract|summary|syntax|example|examples)(_|$)/i;

/**
 * Detects which supported and unsupported capabilities are requested by an intent.
 * @param {string} intentText
 * @param {object} [intent]
 * @returns {{ supported: string[], unsupported: string[] }}
 */
export function detectRequestedCapabilities(intentText = '', intent = null) {
  const text = String(intentText || '');
  const expectedOutcome = String(intent?.expectedOutcome || '').toUpperCase();
  const supported = new Set([
    SUPPORTED_CAPABILITIES.NAVIGATION,
    SUPPORTED_CAPABILITIES.DOM_INSPECTION,
  ]);
  const unsupported = new Set();

  if (/\b(click|open|select|press|button|link|tab)\b/i.test(text)) {
    supported.add(SUPPORTED_CAPABILITIES.CLICKING);
  }
  if (/\b(search|type|enter|fill|query|input)\b/i.test(text)) {
    supported.add(SUPPORTED_CAPABILITIES.TYPING);
  }
  if (/\b(scroll|read|view|inspect)\b/i.test(text)) {
    supported.add(SUPPORTED_CAPABILITIES.SCROLLING);
    supported.add(SUPPORTED_CAPABILITIES.READING_VISIBLE_CONTENT);
  }

  if (EXTRACTION_PATTERN.test(text) || expectedOutcome === 'EXTRACTED_INFORMATION') {
    unsupported.add(UNSUPPORTED_CAPABILITIES.STRUCTURED_INFO_EXTRACTION);
  }
  if (COMPARISON_PATTERN.test(text) || expectedOutcome === 'COMPARISON') {
    unsupported.add(UNSUPPORTED_CAPABILITIES.DATA_COMPARISON);
  }
  if (SUMMARIZATION_PATTERN.test(text) || expectedOutcome === 'SUMMARY') {
    unsupported.add(UNSUPPORTED_CAPABILITIES.SUMMARIZATION);
  }
  if (RECOMMENDATION_PATTERN.test(text) || expectedOutcome === 'RECOMMENDATION') {
    unsupported.add(UNSUPPORTED_CAPABILITIES.RECOMMENDATION);
  }

  return {
    supported: Array.from(supported),
    unsupported: Array.from(unsupported),
  };
}

/**
 * Determines whether an intent entity represents an unsupported information-extraction
 * or synthesis output target rather than a browser navigation/search/form target.
 */
export function isUnsupportedOutputOrExtractionEntity(entity, intentText = '', intent = null) {
  if (!entity || typeof entity !== 'object') return false;
  const name = String(entity.name || '').trim();
  const value = String(entity.value || '').trim();
  if (!value) return false;

  if (EXTRACTION_ENTITY_NAME_PATTERN.test(name)) {
    return true;
  }

  const { unsupported } = detectRequestedCapabilities(intentText, intent);
  if (unsupported.length === 0) return false;

  const escapedVal = value.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const extractClause = new RegExp(
    `\\b(extract|summarize|compare|return|output)\\b[^.!?]{0,60}${escapedVal}`,
    'i'
  );
  return extractClause.test(String(intentText || ''));
}

export function buildCapabilityLimitationMessage(unsupportedCapabilities = []) {
  if (!Array.isArray(unsupportedCapabilities) || unsupportedCapabilities.length === 0) {
    return null;
  }
  const labels = unsupportedCapabilities.map((cap) => {
    if (cap === UNSUPPORTED_CAPABILITIES.STRUCTURED_INFO_EXTRACTION) {
      return 'structured information extraction';
    }
    if (cap === UNSUPPORTED_CAPABILITIES.DATA_COMPARISON) {
      return 'cross-item comparison';
    }
    if (cap === UNSUPPORTED_CAPABILITIES.SUMMARIZATION) {
      return 'content summarization';
    }
    if (cap === UNSUPPORTED_CAPABILITIES.RECOMMENDATION) {
      return 'recommendation synthesis';
    }
    return String(cap).toLowerCase().replace(/_/g, ' ');
  });
  return `Unsupported capability (${labels.join(', ')}): the current Phase 2 browser executor cannot extract or synthesize structured answers automatically; browser steps navigate to and display the relevant page for review.`;
}
