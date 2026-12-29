// Leave Policy Rules Engine & Calculations (Sevavardhini Leave Policy)
// Ported from NGO-new leavePolicy.js for backend enforcement.

const PUBLIC_HOLIDAYS_2026 = [
  '2026-01-26', // Republic Day
  '2026-03-03', // Maha Shivratri
  '2026-03-25', // Holi
  '2026-04-14', // Ambedkar Jayanti
  '2026-05-01', // Maharashtra Day / Labour Day
  '2026-08-15', // Independence Day
  '2026-09-04', // Ganesh Chaturthi
  '2026-10-02', // Gandhi Jayanti
  '2026-10-20', // Dussehra
  '2026-11-08', // Diwali
  '2026-12-25', // Christmas
];

const LEAVE_TYPES = [
  'Casual Leave',
  'Sick Leave',
  'Earned Leave',
  'Short Leave',
  'Maternity Leave',
  'Paternity Leave',
  'Unpaid Leave',
];

const POLICY_CONFIG = {
  SL_ANNUAL: 15,
  CL_ANNUAL: 7,
  EL_ANNUAL_PERMANENT: 15,
  SHORT_LEAVE_MONTHLY: 2,
  MATERNITY_WEEKS: 26,
  PATERNITY_DAYS: 5,
  PROBATION_MONTHS: 6,
  SL_ACCUMULATION_CAP: 14,
  EL_ACCUMULATION_CAP_TIER1: 15,
  EL_ACCUMULATION_CAP_TIER2: 30,
  CL_ACCUMULATION_CAP: 0,
  NO_ENCASHMENT: true,
};

function parseDate(dateStr) {
  if (!dateStr) return null;
  const iso = String(dateStr).slice(0, 10);
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const [y, m, d] = parts;
  return new Date(y, m - 1, d);
}

function formatDate(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function isWeekend(dateStr) {
  const d = parseDate(dateStr);
  if (!d) return false;
  const day = d.getDay();
  return day === 0 || day === 6;
}

function isHoliday(dateStr) {
  return PUBLIC_HOLIDAYS_2026.includes(String(dateStr).slice(0, 10));
}

function calendarDaysBetween(fromStr, toStr) {
  if (!fromStr || !toStr) return 0;
  const from = parseDate(fromStr);
  const to = parseDate(toStr);
  if (!from || !to) return 0;
  const diffTime = to - from;
  if (diffTime < 0) return 0;
  return Math.round(diffTime / (1000 * 60 * 60 * 24)) + 1;
}

function normalizeEmployee(employee) {
  if (!employee) return null;
  const joinedRaw =
    employee.joined_date ||
    employee.joined ||
    (employee.user_created_at ? String(employee.user_created_at).slice(0, 10) : null);
  return {
    id: employee.user_id ?? employee.id,
    joined: joinedRaw ? String(joinedRaw).slice(0, 10) : null,
    gender: employee.gender || null,
    employmentType: employee.employment_type || employee.employmentType || 'permanent',
    contractWorkingDays: Number(employee.contract_working_days ?? employee.contractWorkingDays ?? 0),
  };
}

function normalizeLeave(l) {
  return {
    id: l.leave_id ?? l.id,
    userId: l.user_id ?? l.user,
    type: l.leave_type ?? l.type,
    from: l.from_date ? String(l.from_date).slice(0, 10) : l.from,
    to: l.to_date ? String(l.to_date).slice(0, 10) : l.to,
    duration: l.duration !== undefined && l.duration !== null ? Number(l.duration) : undefined,
    isHalfDay: Boolean(l.is_half_day ?? l.isHalfDay),
    isPreSanctioned: l.is_pre_sanctioned !== undefined ? Boolean(l.is_pre_sanctioned) : l.isPreSanctioned !== false,
    hasMedicalCert: Boolean(l.has_medical_cert ?? l.hasMedicalCert ?? l.medicalCertificate),
    childBirthDate: l.child_birth_date ? String(l.child_birth_date).slice(0, 10) : l.childBirthDate || '',
    reason: l.reason || '',
    status: l.status || 'Pending',
  };
}

function isEmployeeOnProbation(rawEmployee, referenceDate = new Date()) {
  const employee = normalizeEmployee(rawEmployee);
  if (!employee) return false;
  if (employee.employmentType === 'probation') return true;
  if (employee.employmentType === 'contract') return false;
  if (!employee.joined) return false;

  const joined = parseDate(employee.joined);
  if (!joined) return false;
  const probationEnd = new Date(joined);
  probationEnd.setMonth(probationEnd.getMonth() + POLICY_CONFIG.PROBATION_MONTHS);
  return referenceDate < probationEnd;
}

function getYearsOfService(rawEmployee, referenceDate = new Date()) {
  const employee = normalizeEmployee(rawEmployee);
  if (!employee?.joined) return 0;
  const joined = parseDate(employee.joined);
  if (!joined) return 0;
  const diffTime = referenceDate - joined;
  return Math.max(0, diffTime / (1000 * 60 * 60 * 24 * 365.25));
}

function getProRataQuota(annualQuota, joinedDateStr, currentYear = new Date().getFullYear()) {
  if (!joinedDateStr) return annualQuota;
  const joined = parseDate(joinedDateStr);
  if (!joined || joined.getFullYear() < currentYear) {
    return annualQuota;
  }
  if (joined.getFullYear() > currentYear) return 0;
  const startOfYear = new Date(currentYear, 0, 1);
  const endOfYear = new Date(currentYear, 11, 31);
  const totalDaysInYear = (endOfYear - startOfYear) / (1000 * 60 * 60 * 24) + 1;
  const daysActive = Math.max(0, (endOfYear - joined) / (1000 * 60 * 60 * 24) + 1);

  const raw = (daysActive / totalDaysInYear) * annualQuota;
  return Math.round(raw * 2) / 2;
}

function evaluateSandwichRule(fromStr, toStr, isPreSanctioned = true) {
  if (isPreSanctioned) {
    return { applies: false, extraDays: 0, reason: '' };
  }

  const from = parseDate(fromStr);
  const to = parseDate(toStr);
  if (!from || !to) return { applies: false, extraDays: 0, reason: '' };

  const dayBefore = new Date(from);
  dayBefore.setDate(dayBefore.getDate() - 1);
  const dayBeforeStr = formatDate(dayBefore);

  const dayAfter = new Date(to);
  dayAfter.setDate(dayAfter.getDate() + 1);
  const dayAfterStr = formatDate(dayAfter);

  const prevIsOff = isWeekend(dayBeforeStr) || isHoliday(dayBeforeStr);
  const nextIsOff = isWeekend(dayAfterStr) || isHoliday(dayAfterStr);

  if (prevIsOff && nextIsOff) {
    return {
      applies: true,
      extraDays: 2,
      reason: 'CL borders holidays without pre-approval (Sandwich Rule applied).',
    };
  }

  return { applies: false, extraDays: 0, reason: '' };
}

function computeEffectiveDays(rawLeave) {
  const leave = normalizeLeave(rawLeave);
  if (leave.isHalfDay) return 0.5;
  const baseDays = calendarDaysBetween(leave.from, leave.to);
  const sandwich =
    leave.type === 'Casual Leave'
      ? evaluateSandwichRule(leave.from, leave.to, leave.isPreSanctioned !== false)
      : { applies: false, extraDays: 0 };
  return baseDays + (sandwich.applies ? sandwich.extraDays : 0);
}

function calculateEmployeeBalances(rawEmployee, rawLeaves = []) {
  const employee = normalizeEmployee(rawEmployee);
  if (!employee) return null;

  const leaves = rawLeaves.map(normalizeLeave);
  const currentYear = new Date().getFullYear();
  const currentMonth = `${currentYear}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
  const isProbation = isEmployeeOnProbation(employee);
  const yearsWorked = getYearsOfService(employee);
  const isContract = employee.employmentType === 'contract';

  const empApprovedLeaves = leaves.filter((l) => {
    if (Number(l.userId) !== Number(employee.id)) return false;
    if (l.status !== 'Approved') return false;
    const leaveYear = l.from ? parseInt(l.from.slice(0, 4), 10) : currentYear;
    return leaveYear === currentYear;
  });

  const clEntitled = isProbation ? 0 : getProRataQuota(POLICY_CONFIG.CL_ANNUAL, employee.joined, currentYear);
  const clUsed = empApprovedLeaves
    .filter((l) => l.type === 'Casual Leave')
    .reduce((sum, l) => sum + (l.duration ?? computeEffectiveDays(l)), 0);

  const slEntitled = isProbation ? 0 : getProRataQuota(POLICY_CONFIG.SL_ANNUAL, employee.joined, currentYear);
  const slUsed = empApprovedLeaves
    .filter((l) => l.type === 'Sick Leave')
    .reduce((sum, l) => sum + (l.duration ?? computeEffectiveDays(l)), 0);

  let elEntitled = 0;
  if (isContract) {
    const workedDays = employee.contractWorkingDays || 21;
    elEntitled = Math.floor(workedDays / 21);
  } else if (!isProbation) {
    elEntitled = getProRataQuota(POLICY_CONFIG.EL_ANNUAL_PERMANENT, employee.joined, currentYear);
  }
  const elUsed = empApprovedLeaves
    .filter((l) => l.type === 'Earned Leave')
    .reduce((sum, l) => sum + (l.duration ?? computeEffectiveDays(l)), 0);

  const shortLeavesThisMonth = leaves.filter((l) => {
    if (Number(l.userId) !== Number(employee.id)) return false;
    if (l.status === 'Rejected') return false;
    if (l.type !== 'Short Leave') return false;
    return l.from && l.from.startsWith(currentMonth);
  }).length;

  const isFemale = employee.gender?.toLowerCase() === 'female';
  const joinedDate = employee.joined ? parseDate(employee.joined) : new Date();
  const daysOnRolls = Math.max(0, Math.round((new Date() - joinedDate) / (1000 * 60 * 60 * 24)));
  const mlEligible = isFemale && daysOnRolls >= 80;
  const mlUsed = empApprovedLeaves
    .filter((l) => l.type === 'Maternity Leave')
    .reduce((sum, l) => sum + (l.duration ?? computeEffectiveDays(l)), 0);

  const isMale = employee.gender?.toLowerCase() === 'male';
  const plEligible = isMale && !isProbation;
  const plUsed = empApprovedLeaves
    .filter((l) => l.type === 'Paternity Leave')
    .reduce((sum, l) => sum + (l.duration ?? computeEffectiveDays(l)), 0);

  const elCap =
    yearsWorked >= 2 ? POLICY_CONFIG.EL_ACCUMULATION_CAP_TIER2 : POLICY_CONFIG.EL_ACCUMULATION_CAP_TIER1;

  return {
    isProbation,
    isContract,
    yearsWorked: Math.round(yearsWorked * 10) / 10,
    noEncashment: true,
    CL: {
      entitled: clEntitled,
      used: clUsed,
      balance: Math.max(0, clEntitled - clUsed),
      cap: POLICY_CONFIG.CL_ACCUMULATION_CAP,
    },
    SL: {
      entitled: slEntitled,
      used: slUsed,
      balance: Math.max(0, slEntitled - slUsed),
      cap: POLICY_CONFIG.SL_ACCUMULATION_CAP,
    },
    EL: {
      entitled: elEntitled,
      used: elUsed,
      balance: Math.max(0, elEntitled - elUsed),
      cap: elCap,
    },
    shortLeave: {
      monthlyLimit: POLICY_CONFIG.SHORT_LEAVE_MONTHLY,
      usedThisMonth: shortLeavesThisMonth,
      remainingThisMonth: Math.max(0, POLICY_CONFIG.SHORT_LEAVE_MONTHLY - shortLeavesThisMonth),
    },
    ML: {
      eligible: mlEligible,
      daysOnRolls,
      totalDays: POLICY_CONFIG.MATERNITY_WEEKS * 7,
      used: mlUsed,
      balance: Math.max(0, POLICY_CONFIG.MATERNITY_WEEKS * 7 - mlUsed),
    },
    PL: {
      eligible: plEligible,
      totalDays: POLICY_CONFIG.PATERNITY_DAYS,
      used: plUsed,
      balance: Math.max(0, POLICY_CONFIG.PATERNITY_DAYS - plUsed),
    },
  };
}

function validateLeaveApplication(rawInput, rawEmployee, balances, rawExistingLeaves = []) {
  const f = normalizeLeave(rawInput);
  const employee = normalizeEmployee(rawEmployee);
  const existingLeaves = rawExistingLeaves.map(normalizeLeave);

  if (!LEAVE_TYPES.includes(f.type)) {
    return `leave_type must be one of: ${LEAVE_TYPES.join(', ')}`;
  }
  if (!f.from || !f.to) {
    return 'Start and end dates are required.';
  }
  if (f.to < f.from) {
    return 'End date cannot be earlier than start date.';
  }
  if (!f.reason || !f.reason.trim()) {
    return 'A specific reason for absence is required.';
  }
  if (f.isHalfDay && f.from !== f.to) {
    return 'Half day leave requires start and end date to match.';
  }

  const duration = f.isHalfDay ? 0.5 : calendarDaysBetween(f.from, f.to);
  if (duration <= 0) {
    return 'Invalid leave date range.';
  }

  // Overlap Rule: Block duplicate or partly overlapping dates (Pending or Approved)
  const overlappingLeave = existingLeaves.find((l) => {
    if (Number(l.userId) !== Number(employee.id)) return false;
    if (l.status === 'Rejected' || l.status === 'Cancelled') return false;
    if (f.id && Number(l.id) === Number(f.id)) return false;

    const lFrom = parseDate(l.from);
    const lTo = parseDate(l.to);
    const fFrom = parseDate(f.from);
    const fTo = parseDate(f.to);
    if (!lFrom || !lTo || !fFrom || !fTo) return false;

    return fFrom <= lTo && fTo >= lFrom;
  });

  if (overlappingLeave) {
    return `You already have a ${overlappingLeave.status.toLowerCase()} ${overlappingLeave.type} (${overlappingLeave.from} to ${overlappingLeave.to}) overlapping these dates.`;
  }

  if (balances.isProbation && f.type !== 'Unpaid Leave') {
    return 'Employees on probation (first 6 months) are not eligible for paid leave. Please apply for Unpaid Leave (subject to CEO/GM approval).';
  }

  if (f.type === 'Casual Leave') {
    if (duration > 3) {
      return 'Casual Leave cannot exceed 3 consecutive days at a time.';
    }
    if (duration > balances.CL.balance) {
      return `Insufficient Casual Leave balance. You only have ${balances.CL.balance} CL remaining.`;
    }
  }

  if (f.type === 'Earned Leave') {
    if (f.isHalfDay || duration < 1) {
      return 'Earned Leave (EL) must be availed for a minimum of 1 full day.';
    }
    if (duration > balances.EL.balance) {
      return `Insufficient Earned Leave balance. You only have ${balances.EL.balance} EL remaining.`;
    }
  }

  if (f.type === 'Sick Leave') {
    if (duration > 3 && !f.hasMedicalCert) {
      return 'For Sick Leave exceeding 3 days, a medical certificate issued by a registered doctor is mandatory.';
    }
    if (duration > balances.SL.balance) {
      return `Insufficient Sick Leave balance. You only have ${balances.SL.balance} SL remaining.`;
    }
  }

  if (f.type === 'Short Leave') {
    if (balances.shortLeave.remainingThisMonth <= 0) {
      return 'You have already used your quota of 2 Short Leaves for this calendar month.';
    }
    if (f.from !== f.to) {
      return 'Short Leave is for a few hours on a single day. Start and end date must match.';
    }
  }

  if (f.type === 'Maternity Leave') {
    if (!balances.ML.eligible) {
      return 'Maternity Leave is eligible only for female regular employees who have completed at least 80 days on rolls.';
    }
    if (duration > balances.ML.balance) {
      return `Maternity leave requested exceeds remaining entitlement (${balances.ML.balance} days).`;
    }
  }

  if (f.type === 'Paternity Leave') {
    if (!balances.PL.eligible) {
      return 'Paternity leave is eligible only for regular male employees who have completed probation.';
    }
    if (duration > 5) {
      return 'Paternity leave is strictly limited to 5 days and must be taken in one continuous spell.';
    }
    if (f.childBirthDate) {
      const birth = parseDate(f.childBirthDate);
      const leaveStart = parseDate(f.from);
      if (birth && leaveStart) {
        const daysSinceBirth = (leaveStart - birth) / (1000 * 60 * 60 * 24);
        if (daysSinceBirth > 90 || daysSinceBirth < 0) {
          return "Paternity leave must be availed within 90 days from the child's date of birth.";
        }
      }
    }
  }

  // Combination Rule (Section 5.3.6): SL, CL, and EL shall not be combined adjacently
  const conflictingAdjacent = existingLeaves.find((l) => {
    if (Number(l.userId) !== Number(employee.id)) return false;
    if (l.status === 'Rejected') return false;
    if (f.id && Number(l.id) === Number(f.id)) return false;
    const combinable = ['Casual Leave', 'Sick Leave', 'Earned Leave'];
    if (!combinable.includes(l.type) || !combinable.includes(f.type) || l.type === f.type) {
      return false;
    }

    const lFrom = parseDate(l.from);
    const lTo = parseDate(l.to);
    const fFrom = parseDate(f.from);
    const fTo = parseDate(f.to);
    if (!lFrom || !lTo || !fFrom || !fTo) return false;

    const gapAfterExisting = Math.abs((fFrom - lTo) / (1000 * 60 * 60 * 24));
    const gapBeforeExisting = Math.abs((lFrom - fTo) / (1000 * 60 * 60 * 24));
    return gapAfterExisting <= 1 || gapBeforeExisting <= 1;
  });

  if (conflictingAdjacent && !rawInput.ceo_exemption && !rawInput.ceoExemption) {
    return `Policy Notice: ${f.type} cannot be combined directly with adjacent ${conflictingAdjacent.type} without CEO/GM special approval.`;
  }

  return null;
}

module.exports = {
  PUBLIC_HOLIDAYS_2026,
  LEAVE_TYPES,
  POLICY_CONFIG,
  calendarDaysBetween,
  evaluateSandwichRule,
  computeEffectiveDays,
  calculateEmployeeBalances,
  validateLeaveApplication,
};
