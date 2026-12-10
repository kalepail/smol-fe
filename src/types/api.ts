/**
 * API request and response types
 */

import type { Smol } from './domain';

export interface Pagination {
  nextCursor: string | null;
  hasMore: boolean;
}

export interface ArtistProfile {
  Username: string | null;
  Address: string;
}

export interface SmolListResponse {
  smols: Smol[];
  users?: ArtistProfile[];
  pagination?: Pagination;
}

export interface PendingSmol {
  id: string;
  title: string | null;
  has_image: boolean;
  status: 'queued' | 'running' | 'failed';
}

export interface ArtistSmolsResponse extends SmolListResponse {
  artist: ArtistProfile | null;
  users: ArtistProfile[];
  pagination: Pagination;
}
