import { createWorker, TenantBurstRateLimiter, CrawlCoordinator } from "../../src/index.js";

export { TenantBurstRateLimiter, CrawlCoordinator };

export default createWorker({
  tenantBurstLimit: 100,
  tenantBurstWindowMs: 60_000,
  acceptanceNetworkProbe: true,
  acceptanceDnsRebindingProbe: true,
});
