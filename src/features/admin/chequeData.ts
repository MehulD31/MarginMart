import { useQuery } from '@tanstack/react-query'
import { supabase } from '../../shared/api/supabase'
import { must } from '../../shared/api/db'
import type { Cheque } from './cheque'

/** Every open cheque plus closed ones from the last 120 days (cheques_list RPC). */
export const useCheques = (refetch = false) => useQuery({
  queryKey: ['cheques'],
  queryFn: () => must<Cheque[]>(supabase.rpc('cheques_list')),
  refetchInterval: refetch ? 120_000 : false,
  staleTime: 30_000,
})
