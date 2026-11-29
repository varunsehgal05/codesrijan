export function areProblemStatementsReleased(hackathon, now = new Date()) {
    if (!hackathon) return false;
    const status = typeof hackathon.status === 'string' ? hackathon.status.toLowerCase().trim() : '';
    if (hackathon.isArchived === true || ['draft', 'cancelled', 'canceled', 'archived'].includes(status)) return false;
    if (!['registration_open', 'registration_closed', 'active', 'upcoming', 'submission_open', 'evaluation', 'completed'].includes(status)) return false;
    if (hackathon.problemRevealMode === 'manual') return hackathon.problemStatementsRevealed === true;
    if (hackathon.problemRevealMode === 'immediate') return true;
    if (hackathon.problemRevealMode !== 'at_start' || hackathon.startDate == null) return false;
    const start = new Date(hackathon.startDate);
    return Number.isFinite(start.getTime()) && now >= start;
}
