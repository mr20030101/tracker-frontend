import { supabase } from './api'

// A lead moves one of their CBs to another lead in the same program: Bootcamp to Bootcamp, RST to
// RST (20261218_lead_transfer_cbs.sql). Admins and team managers set lead_id directly, as before.

export interface ProgramLead {
  id: string
  name: string
}

/** The active leads in the calling lead's program, themselves included. Empty for anyone else. */
export async function fetchSameProgramLeads(): Promise<ProgramLead[]> {
  const { data, error } = await supabase.rpc('same_program_leads')
  if (error) throw error
  return (data ?? []) as ProgramLead[]
}

/** Moves one of the calling lead's contributors to another lead in their program. */
export async function moveContributor(userId: string, leadId: string): Promise<void> {
  const { error } = await supabase.rpc('move_contributor', { p_user_id: userId, p_lead_id: leadId })
  if (error) throw error
}
