import { apiClient } from "@/lib/api-client";

export type ManagedUser = {
  id: string;
  email: string;
  fullName: string;
  role: string;
  tenantId: string | null;
  isActive: boolean;
  createdAt: string;
};

export type CdrTable = {
  id: string;
  tableName: string;
  displayName: string;
};

export const adminUsersService = {
  /**
   * Fetches all users from public.users via a server-side API route
   * (never queries Supabase directly from the browser).
   */
  async getAllUsers(): Promise<ManagedUser[]> {
    const res = await apiClient.get("/admin/users");
    const data = res.data;
    return data.map((row: any) => ({
      id: row.id,
      email: row.email,
      fullName: row.full_name,
      role: row.role,
      tenantId: row.tenant_id ?? null,
      isActive: row.is_active,
      createdAt: row.created_at,
    }));
  },

  async getCdrTables(): Promise<CdrTable[]> {
    return [];
  },

  async getUserCdrAccess(_userId: string): Promise<string[]> {
    return [];
  },

  async grantAccess(_userId: string, _cdrTableId: string): Promise<void> {
    throw new Error("CDR table access management must be performed via server API.");
  },

  async revokeAccess(_userId: string, _cdrTableId: string): Promise<void> {
    throw new Error("CDR table access management must be performed via server API.");
  },
};
