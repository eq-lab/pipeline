// Test helper (#2915): an API stand-in that records every call and reports no pending lock.
import { setEvmTxRecorder } from "./write";

setEvmTxRecorder({
  record: async () => ({ pending: false, recordId: "rec-test" }),
  reportHash: async () => ({}),
  abandon: async () => ({}),
});
