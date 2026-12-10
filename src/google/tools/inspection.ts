import { getSearchConsoleClient } from '../client.js';
import type { searchconsole_v1 } from 'googleapis';
import { limitConcurrency } from '../../common/concurrency.js';
import {
  admittedInspection, inspectionBatchAdmissions, validateInspectionRequest,
  InspectionEvidenceError,
  type InspectionAdmission, type InspectionBatchAdmission,
} from './inspection-native.js';

/** Every caller, including legacy aliases, crosses this admission boundary. */
export async function inspectUrl(
  siteUrl: string,
  inspectionUrl: string,
  languageCode: string = 'en-US',
  existingClient?: searchconsole_v1.Searchconsole,
  admission?: InspectionAdmission,
): Promise<searchconsole_v1.Schema$InspectUrlIndexResponse> {
  if (!admission) throw new Error('Caller-supplied requestId and context required for Google URL Inspection');
  const request = validateInspectionRequest({...admission, property: siteUrl, url: inspectionUrl});
  return admittedInspection(request, async (bound) => {
    // Resolve credentials only after a committed admission. Never rewrite property/URL.
    const client = existingClient || await getSearchConsoleClient(bound.property);
    const res = await client.urlInspection.index.inspect({
      requestBody: {inspectionUrl: bound.url, siteUrl: bound.property, languageCode},
    }, {retry: false});
    return res.data;
  });
}

export async function inspectBatch(
  siteUrl: string,
  inspectionUrls: string[],
  languageCode: string = 'en-US',
  admission?: InspectionBatchAdmission,
): Promise<Array<{url: string; requestId: string; result?: searchconsole_v1.Schema$InspectUrlIndexResponse; error?: string; rawResponse?: unknown; recoveryPath?: string; recoveryError?: string}>> {
  // Validate the entire batch before starting any admission or resolving credentials.
  const requests = inspectionBatchAdmissions(siteUrl, inspectionUrls, admission);
  return limitConcurrency(requests, 5, async (request) => {
    const url = request.url;
    try {
      const result = await inspectUrl(siteUrl, url, languageCode, undefined, request);
      return {url, requestId: request.requestId, result};
    } catch (error) {
      return {url, requestId: request.requestId, error: (error as Error).message,
        ...(error instanceof InspectionEvidenceError && error.rawResponse !== null ? {rawResponse: error.rawResponse, recoveryPath: error.recoveryPath, recoveryError: error.recoveryError} : {})};
    }
  });
}
