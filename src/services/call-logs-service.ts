import { API_ENDPOINTS } from "@/config/endpoints";
import { apiClient } from "@/lib/api-client";
import { requestWithFallback } from "@/lib/request";
import { CallLog } from "@/types/call-log";
import { DateRangeParams, PaginationParams } from "@/types/common";
import { CdrEntry } from "@/types/cdr";

export type CallLogsParams = PaginationParams &
  DateRangeParams & {
    search?: string;
    status?: CallLog["status"];
    agent?: string;
  };

export const callLogsService = {
  async getCallLogs(params?: CallLogsParams): Promise<CallLog[]> {
    return requestWithFallback<CallLog[]>({
      request: async () => {
        const response = await apiClient.get<CallLog[]>(API_ENDPOINTS.callLogs.list, { params });
        return response.data;
      },
      fallback: () => [],
    });
  },

  async getCdrEntries(): Promise<CdrEntry[]> {
    return requestWithFallback<CdrEntry[]>({
      request: async () => {
        const response = await apiClient.get<CdrEntry[]>(API_ENDPOINTS.callLogs.list);
        return response.data;
      },
      fallback: () => [],
    });
  },
};
