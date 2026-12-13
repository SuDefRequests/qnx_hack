export interface AuthUser {
  id: string;
  name: string;
  email: string;
  createdAt: string | null;
}

export interface SessionGrant {
  user: AuthUser;
  token: string;
  expiresAt: string;
}
