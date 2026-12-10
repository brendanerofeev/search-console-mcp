import * as googleInspection from "../../google/tools/inspection.js";
import * as bingInspection from "../../bing/tools/inspection.js";
import * as pagespeed from "../../google/tools/pagespeed.js";
import { executeParallel } from "../../common/utils/parallel.js";
import { inspectionBatchAdmissions, InspectionEvidenceError, type InspectionContext } from "../../google/tools/inspection-native.js";

/**
 * inspection_inspect: Inspect indexing, canonical, and crawl status for single or batch URLs.
 */
export async function inspectionInspectHandler(args: {
  siteUrl: string;
  urls: string[];
  engine?: "google" | "bing" | "all";
  requestId?: string;
  operationId?: string;
  requestIds?: string[];
  context?: InspectionContext;
  siteId?: string | null;
}) {
  const engine = args.engine ?? "all";
  const urls = args.urls;
  const usesGoogle = engine === "google" || engine === "all";
  if (args.requestId && (urls.length !== 1 || args.operationId || args.requestIds)) throw new Error('requestId is for a single URL only; supply one identity mode');
  const admission = usesGoogle ? {
    operationId: args.operationId,
    requestIds: args.requestId ? [args.requestId] : args.requestIds,
    context: args.context!, siteId: args.siteId ?? null,
  } : undefined;
  // Fail before any engine dispatch when Google identity/context is missing.
  const requests = usesGoogle ? inspectionBatchAdmissions(args.siteUrl, urls, admission) : [];

  const results = await executeParallel({
    google: (engine === "google" || engine === "all")
      ? async () => {
          try {
            return await (urls.length === 1 ? googleInspection.inspectUrl(args.siteUrl, urls[0], 'en-US', undefined, requests[0]) : googleInspection.inspectBatch(args.siteUrl, urls, 'en-US', admission));
          } catch (error) {
            if (!(error instanceof InspectionEvidenceError)) throw error;
            return {error: error.message, requestId: error.requestId, rawResponse: error.rawResponse,
              recoveryPath: error.recoveryPath, recoveryError: error.recoveryError, retryable: false};
          }
        }
      : null,
    bing: (engine === "bing" || engine === "all")
      ? async () => {
          const bingResults: any[] = [];
          for (const url of urls) {
            const info = await bingInspection.getUrlInfo(args.siteUrl, url);
            bingResults.push(info);
          }
          return urls.length === 1 ? bingResults[0] : bingResults;
        }
      : null,
  });

  const failed = Object.values(results).some(value => Array.isArray(value)
    ? value.some(item => Boolean(item?.error)) : Boolean(value?.error));
  return {
    ...(failed ? { isError: true } : {}),
    content: [{ type: "text", text: JSON.stringify(results, null, 2) }]
  };
}

/**
 * pagespeed_analyze: Run PageSpeed Insights and Core Web Vitals performance analysis.
 */
export async function pagespeedAnalyzeHandler(args: {
  url: string;
  strategy?: "mobile" | "desktop";
  category?: string[];
  cwvOnly?: boolean;
}) {
  if (args.cwvOnly) {
    const result = await pagespeed.getCoreWebVitals(args.url);
    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
    };
  }

  const result = await pagespeed.analyzePageSpeed(args.url, args.strategy);
  return {
    content: [{ type: "text", text: JSON.stringify(result, null, 2) }]
  };
}
