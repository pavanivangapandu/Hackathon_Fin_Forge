import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Briefcase,
  CheckCircle2,
  Edit3,
  Landmark,
  ShieldCheck,
  Upload,
  User,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { SignatureSection } from '../components/SignatureSection';
import { syncUserProfileToFirestore } from '../lib/firebase';
import { DetailedUserProfile, EmploymentCategory, UserProfile } from '../types';

interface ProfileFormState {
  fullName: string;
  dateOfBirth: string;
  gender: string;
  email: string;
  mobileNumber: string;
  avatarDataUrl: string;
  nationality: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  occupation: string;
  employmentStatus: string;
  companyName: string;
  monthlyIncome: string;
  incomeSource: string;
  workExperienceYears: string;
  educationQualification: string;
  employmentType: EmploymentCategory;
  monthlyExpenses: string;
  existingLoansCount: string;
  existingMonthlyEmi: string;
  repaymentHistoryScore: string;
  preferredLoanAmount: string;
  loanPurpose: string;
  confirmed: boolean;
}

const STEPS = [
  { id: 1, title: 'Personal Info', icon: User },
  { id: 2, title: 'Professional Info', icon: Briefcase },
  { id: 3, title: 'Financial Info', icon: Landmark },
  { id: 4, title: 'Confirmation', icon: CheckCircle2 },
];

export function ProfileWizardPage() {
  const { user, apiFetch, updateUser, navigate, notify } = useAuth();
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [completedBanner, setCompletedBanner] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState<ProfileFormState>({
    fullName: user?.fullName || '',
    dateOfBirth: '',
    gender: '',
    email: user?.email || '',
    mobileNumber: '',
    avatarDataUrl: '',
    nationality: '',
    address: '',
    city: '',
    state: '',
    postalCode: '',
    occupation: '',
    employmentStatus: '',
    companyName: '',
    monthlyIncome: '',
    incomeSource: '',
    workExperienceYears: '',
    educationQualification: '',
    employmentType: 'Salaried',
    monthlyExpenses: '',
    existingLoansCount: '0',
    existingMonthlyEmi: '0',
    repaymentHistoryScore: '80',
    preferredLoanAmount: '',
    loanPurpose: '',
    confirmed: false,
  });

  useEffect(() => {
    let active = true;
    apiFetch<{ profile: DetailedUserProfile | null }>('/api/profile')
      .then((res) => {
        if (!active) return;
        const p = res.profile;
        if (p) {
          setForm({
            fullName: p.fullName || user?.fullName || '',
            dateOfBirth: p.dateOfBirth || '',
            gender: p.gender || '',
            email: p.email || user?.email || '',
            mobileNumber: p.mobileNumber || '',
            avatarDataUrl: p.avatarDataUrl || '',
            nationality: p.nationality || '',
            address: p.address || '',
            city: p.city || '',
            state: p.state || '',
            postalCode: p.postalCode || '',
            occupation: p.occupation || '',
            employmentStatus: p.employmentStatus || '',
            companyName: p.companyName || '',
            monthlyIncome: p.monthlyIncome ? String(p.monthlyIncome) : '',
            incomeSource: p.incomeSource || '',
            workExperienceYears: p.workExperienceYears !== undefined ? String(p.workExperienceYears) : '',
            educationQualification: p.educationQualification || '',
            employmentType: p.employmentType || 'Salaried',
            monthlyExpenses: p.monthlyExpenses !== undefined ? String(p.monthlyExpenses) : '',
            existingLoansCount: p.existingLoansCount !== undefined ? String(p.existingLoansCount) : '0',
            existingMonthlyEmi: p.existingMonthlyEmi !== undefined ? String(p.existingMonthlyEmi) : '0',
            repaymentHistoryScore: p.repaymentHistoryScore !== undefined ? String(p.repaymentHistoryScore) : '80',
            preferredLoanAmount: p.preferredLoanAmount ? String(p.preferredLoanAmount) : '',
            loanPurpose: p.loanPurpose || '',
            confirmed: Boolean(p.confirmed),
          });
        }
      })
      .catch(() => {
        // Basic user without profile yet: keep empty inputs cleanly
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [apiFetch, user?.email, user?.fullName]);

  function setField<K extends keyof ProfileFormState>(key: K, value: ProfileFormState[K]) {
    setForm((prev) => ({ ...prev, [key]: value }));
    setError(null);
  }

  function handleAvatarUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please select a valid JPG or PNG photograph.');
      return;
    }
    if (file.size > 350 * 1024) {
      setError('Profile photo must be under 350 KB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setField('avatarDataUrl', reader.result);
      }
    };
    reader.readAsDataURL(file);
  }

  function validateStep(currentStep: number): string | null {
    if (currentStep === 1) {
      if (form.fullName.trim().length < 2) return 'Full name is required.';
      if (!form.dateOfBirth) return 'Date of birth is required.';
      if (!form.email.trim()) return 'Email address is required.';
      if (form.mobileNumber.trim().length < 6) return 'Valid mobile number is required.';
      if (!form.nationality.trim()) return 'Nationality is required.';
      if (!form.address.trim() || !form.city.trim() || !form.state.trim() || !form.postalCode.trim()) {
        return 'Complete residential address, city, state, and postal code are required.';
      }
    }
    if (currentStep === 2) {
      if (!form.occupation.trim()) return 'Occupation is required.';
      if (!form.employmentStatus.trim()) return 'Employment status is required.';
      if (!form.companyName.trim()) return 'Company / Organization or Institution name is required.';
      if (!form.incomeSource.trim()) return 'Primary income source is required.';
      if (!form.educationQualification.trim()) return 'Education qualification is required.';
      if (!form.monthlyIncome || Number(form.monthlyIncome) <= 0) {
        return 'Monthly income must be greater than zero.';
      }
    }
    if (currentStep === 3) {
      if (!form.monthlyIncome || Number(form.monthlyIncome) <= 0) return 'Monthly income is required.';
      if (form.monthlyExpenses === '' || Number(form.monthlyExpenses) < 0) return 'Monthly expenses are required.';
      if (form.existingMonthlyEmi === '' || Number(form.existingMonthlyEmi) < 0) {
        return 'Existing monthly EMI is required (enter 0 if none).';
      }
      if (!form.preferredLoanAmount || Number(form.preferredLoanAmount) <= 0) {
        return 'Preferred loan amount is required.';
      }
      if (!form.loanPurpose.trim()) return 'Loan purpose is required.';
    }
    return null;
  }

  function nextStep() {
    const err = validateStep(step);
    if (err) {
      setError(err);
      return;
    }
    setStep((s) => Math.min(4, s + 1));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    for (const s of [1, 2, 3]) {
      const err = validateStep(s);
      if (err) {
        setStep(s);
        setError(err);
        return;
      }
    }
    if (!form.confirmed) {
      setError('Please check the confirmation box confirming all profile information is accurate.');
      return;
    }

    setSaving(true);
    setError(null);
    try {
      const payload = {
        fullName: form.fullName.trim(),
        dateOfBirth: form.dateOfBirth,
        gender: form.gender.trim(),
        email: form.email.trim().toLowerCase(),
        mobileNumber: form.mobileNumber.trim(),
        avatarDataUrl: form.avatarDataUrl,
        nationality: form.nationality.trim(),
        address: form.address.trim(),
        city: form.city.trim(),
        state: form.state.trim(),
        postalCode: form.postalCode.trim(),
        occupation: form.occupation.trim(),
        employmentStatus: form.employmentStatus.trim(),
        companyName: form.companyName.trim(),
        incomeSource: form.incomeSource.trim(),
        workExperienceYears: Number(form.workExperienceYears || 0),
        educationQualification: form.educationQualification.trim(),
        employmentType: form.employmentType,
        monthlyIncome: Number(form.monthlyIncome),
        monthlyExpenses: Number(form.monthlyExpenses || 0),
        existingLoansCount: Number(form.existingLoansCount || 0),
        existingMonthlyEmi: Number(form.existingMonthlyEmi || 0),
        preferredLoanAmount: Number(form.preferredLoanAmount),
        loanPurpose: form.loanPurpose.trim(),
        confirmed: true,
      };

      const res = await apiFetch<{ user: UserProfile; profile: DetailedUserProfile }>('/api/profile', {
        method: 'PUT',
        body: JSON.stringify(payload),
      });

      updateUser(res.user);
      void syncUserProfileToFirestore({
        uid: res.user.id,
        fullName: res.profile.fullName,
        dateOfBirth: res.profile.dateOfBirth,
        gender: res.profile.gender,
        email: res.profile.email,
        mobileNumber: res.profile.mobileNumber,
        nationality: res.profile.nationality,
        address: res.profile.address,
        city: res.profile.city,
        state: res.profile.state,
        postalCode: res.profile.postalCode,
        occupation: res.profile.occupation,
        employmentStatus: res.profile.employmentStatus,
        companyName: res.profile.companyName,
        incomeSource: res.profile.incomeSource,
        workExperienceYears: res.profile.workExperienceYears,
        educationQualification: res.profile.educationQualification,
        employmentType: res.profile.employmentType,
        monthlyIncome: res.profile.monthlyIncome,
        monthlyExpenses: res.profile.monthlyExpenses,
        existingLoansCount: res.profile.existingLoansCount,
        existingMonthlyEmi: res.profile.existingMonthlyEmi,
        repaymentHistoryScore: res.profile.repaymentHistoryScore,
        preferredLoanAmount: res.profile.preferredLoanAmount,
        loanPurpose: res.profile.loanPurpose,
        completionPercent: 100,
        confirmed: true,
        updatedAt: res.profile.updatedAt,
      });

      setCompletedBanner(true);
      notify('success', 'Profile saved and marked 100% Completed!');
    } catch (err: any) {
      setError(err.message || 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  }

  const completionPercent = Math.round(((step - 1) / 3) * 75 + (form.confirmed ? 25 : 0));

  if (loading) {
    return <div className="h-72 bg-white border border-slate-200 rounded-xl animate-pulse" />;
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h2 className="font-display text-xl font-bold text-slate-900">
              Multi-Step Profile Creation
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Enter your authentic personal, professional, and financial details. No fields are auto-populated with
              mock data.
            </p>
          </div>
          <span className="font-mono text-xs font-semibold text-blue-700 whitespace-nowrap">
            {user?.profileStatus === 'COMPLETED' ? '100% Completed' : `Step ${step} of 4 · ${completionPercent}%`}
          </span>
        </div>

        {/* Progress Bar */}
        <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
          <div
            className="h-full bg-blue-600 transition-all duration-300"
            style={{ width: `${user?.profileStatus === 'COMPLETED' && step === 4 ? 100 : step * 25}%` }}
          />
        </div>

        {/* Step Indicators */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          {STEPS.map((s) => {
            const Icon = s.icon;
            const active = step === s.id;
            const done = step > s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  if (s.id < step) setStep(s.id);
                }}
                className={`flex items-center gap-2 px-3 py-2.5 rounded-lg border text-xs font-semibold transition-colors ${
                  active
                    ? 'border-blue-600 bg-blue-50 text-blue-800'
                    : done
                      ? 'border-emerald-200 bg-emerald-50/50 text-emerald-800'
                      : 'border-slate-200 bg-white text-slate-500'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {s.id}. {s.title}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {completedBanner && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            <div>
              <h3 className="font-display text-base font-bold text-emerald-950">Profile Completed (100%)</h3>
              <p className="text-xs text-emerald-800 mt-1">
                Your personal, professional, and financial records are saved. Continue to Digital Identity & Demo KYC to
                unlock loan submissions.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('identity-kyc')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-semibold whitespace-nowrap shrink-0"
          >
            <ShieldCheck className="w-4 h-4" />
            <span>Proceed to Identity & KYC</span>
          </button>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-sm text-red-700">{error}</div>
      )}

      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
        {step === 1 && (
          <div className="space-y-5">
            <h3 className="font-display text-lg font-bold text-slate-900">Step 1 – Personal Information</h3>

            <div className="flex flex-col sm:flex-row sm:items-center gap-4 p-4 rounded-xl bg-slate-50 border border-slate-200">
              <div className="w-16 h-16 rounded-full bg-slate-200 border border-slate-300 overflow-hidden flex items-center justify-center shrink-0">
                {form.avatarDataUrl ? (
                  <img src={form.avatarDataUrl} alt="Profile preview" className="w-full h-full object-cover" />
                ) : (
                  <User className="w-7 h-7 text-slate-500" />
                )}
              </div>
              <div className="flex-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Profile Photograph (Optional, JPG/PNG under 350 KB)
                </label>
                <label className="mt-2 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" />
                  <span>Upload Photo</span>
                  <input type="file" accept="image/png,image/jpeg,image/jpg" onChange={handleAvatarUpload} className="hidden" />
                </label>
              </div>
            </div>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name *</label>
                <input
                  type="text"
                  value={form.fullName}
                  onChange={(e) => setField('fullName', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Date of Birth *</label>
                <input
                  type="date"
                  value={form.dateOfBirth}
                  onChange={(e) => setField('dateOfBirth', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Gender (Optional)</label>
                <select
                  value={form.gender}
                  onChange={(e) => setField('gender', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="">Prefer not to specify</option>
                  <option value="Female">Female</option>
                  <option value="Male">Male</option>
                  <option value="Non-Binary">Non-Binary</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Email *</label>
                <input
                  type="email"
                  value={form.email}
                  onChange={(e) => setField('email', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Mobile Number *</label>
                <input
                  type="tel"
                  value={form.mobileNumber}
                  onChange={(e) => setField('mobileNumber', e.target.value)}
                  placeholder="+91 98XXXXXXXX"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Nationality *</label>
                <input
                  type="text"
                  value={form.nationality}
                  onChange={(e) => setField('nationality', e.target.value)}
                  placeholder="e.g., Indian"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Street Address *</label>
                <input
                  type="text"
                  value={form.address}
                  onChange={(e) => setField('address', e.target.value)}
                  placeholder="House/Flat No., Street, Locality"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">City *</label>
                <input
                  type="text"
                  value={form.city}
                  onChange={(e) => setField('city', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">State *</label>
                <input
                  type="text"
                  value={form.state}
                  onChange={(e) => setField('state', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Postal Code *</label>
                <input
                  type="text"
                  value={form.postalCode}
                  onChange={(e) => setField('postalCode', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>

            <div className="pt-2">
              <SignatureSection compact />
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5">
            <h3 className="font-display text-lg font-bold text-slate-900">Step 2 – Professional Information</h3>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Employment Type *</label>
                <select
                  value={form.employmentType}
                  onChange={(e) => setField('employmentType', e.target.value as EmploymentCategory)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
                >
                  <option value="Salaried">Salaried</option>
                  <option value="Self-Employed">Self-Employed</option>
                  <option value="Business Owner">Business Owner</option>
                  <option value="Freelancer">Freelancer</option>
                  <option value="Student">Student</option>
                </select>
                <p className="text-[11px] text-slate-500 mt-1">
                  Determines required document checklist during loan application.
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Employment Status *</label>
                <input
                  type="text"
                  value={form.employmentStatus}
                  onChange={(e) => setField('employmentStatus', e.target.value)}
                  placeholder="e.g., Full-Time / Undergraduate / Proprietor"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Occupation *</label>
                <input
                  type="text"
                  value={form.occupation}
                  onChange={(e) => setField('occupation', e.target.value)}
                  placeholder="e.g., Software Engineer / Student"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Company / Organization *</label>
                <input
                  type="text"
                  value={form.companyName}
                  onChange={(e) => setField('companyName', e.target.value)}
                  placeholder="Employer, business, or university name"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Monthly Income (₹) *</label>
                <input
                  type="number"
                  min={1}
                  value={form.monthlyIncome}
                  onChange={(e) => setField('monthlyIncome', e.target.value)}
                  placeholder="Enter monthly income or guardian support"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Income Source *</label>
                <input
                  type="text"
                  value={form.incomeSource}
                  onChange={(e) => setField('incomeSource', e.target.value)}
                  placeholder="e.g., Monthly Salary / Consulting / Family Support"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Work Experience (Years) *</label>
                <input
                  type="number"
                  min={0}
                  step="0.5"
                  value={form.workExperienceYears}
                  onChange={(e) => setField('workExperienceYears', e.target.value)}
                  placeholder="0"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Education Qualification *</label>
                <input
                  type="text"
                  value={form.educationQualification}
                  onChange={(e) => setField('educationQualification', e.target.value)}
                  placeholder="e.g., B.Tech Computer Science"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-5">
            <h3 className="font-display text-lg font-bold text-slate-900">Step 3 – Financial Information</h3>

            <div className="grid sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Monthly Income (₹) *</label>
                <input
                  type="number"
                  min={1}
                  value={form.monthlyIncome}
                  onChange={(e) => setField('monthlyIncome', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Monthly Expenses (₹) *</label>
                <input
                  type="number"
                  min={0}
                  value={form.monthlyExpenses}
                  onChange={(e) => setField('monthlyExpenses', e.target.value)}
                  placeholder="e.g., 18000"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Existing Loans Count *</label>
                <input
                  type="number"
                  min={0}
                  value={form.existingLoansCount}
                  onChange={(e) => setField('existingLoansCount', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Existing Monthly EMI (₹) *</label>
                <input
                  type="number"
                  min={0}
                  value={form.existingMonthlyEmi}
                  onChange={(e) => setField('existingMonthlyEmi', e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="p-3.5 rounded-lg border border-teal-200 bg-teal-50/70">
                <div className="text-xs font-semibold text-teal-900">
                  FinChain Credit Score (FCCS) — Automated &amp; Read-Only
                </div>
                <p className="text-[11px] text-teal-800 mt-1 leading-relaxed">
                  Your credit score and repayment history are calculated automatically by the backend from verified KYC, profile, and loan repayment records (simulated prototype engine, not an official CIBIL score).
                </p>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Preferred Loan Amount (₹) *</label>
                <input
                  type="number"
                  min={1000}
                  value={form.preferredLoanAmount}
                  onChange={(e) => setField('preferredLoanAmount', e.target.value)}
                  placeholder="e.g., 30000"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Loan Purpose *</label>
                <input
                  type="text"
                  value={form.loanPurpose}
                  onChange={(e) => setField('loanPurpose', e.target.value)}
                  placeholder="e.g., Higher Education Tuition / Equipment Purchase / Working Capital"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 text-sm focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
            </div>
          </div>
        )}

        {step === 4 && (
          <div className="space-y-6">
            <h3 className="font-display text-lg font-bold text-slate-900">Step 4 – Profile Confirmation</h3>

            <div className="grid md:grid-cols-3 gap-4">
              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                  <span className="font-bold text-slate-900">Personal Info</span>
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                  >
                    <Edit3 className="w-3 h-3" /> Edit
                  </button>
                </div>
                <p><span className="text-slate-500">Name:</span> {form.fullName}</p>
                <p><span className="text-slate-500">DOB:</span> {form.dateOfBirth}</p>
                <p><span className="text-slate-500">Mobile:</span> {form.mobileNumber}</p>
                <p><span className="text-slate-500">Nationality:</span> {form.nationality}</p>
                <p><span className="text-slate-500">Location:</span> {form.city}, {form.state} {form.postalCode}</p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                  <span className="font-bold text-slate-900">Professional Info</span>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                  >
                    <Edit3 className="w-3 h-3" /> Edit
                  </button>
                </div>
                <p><span className="text-slate-500">Category:</span> {form.employmentType}</p>
                <p><span className="text-slate-500">Occupation:</span> {form.occupation}</p>
                <p><span className="text-slate-500">Status:</span> {form.employmentStatus}</p>
                <p><span className="text-slate-500">Org:</span> {form.companyName}</p>
                <p><span className="text-slate-500">Education:</span> {form.educationQualification}</p>
              </div>

              <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-xs">
                <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                  <span className="font-bold text-slate-900">Financial Info</span>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="inline-flex items-center gap-1 text-blue-600 font-semibold hover:underline"
                  >
                    <Edit3 className="w-3 h-3" /> Edit
                  </button>
                </div>
                <p><span className="text-slate-500">Monthly Income:</span> ₹{Number(form.monthlyIncome || 0).toLocaleString('en-IN')}</p>
                <p><span className="text-slate-500">Monthly Expenses:</span> ₹{Number(form.monthlyExpenses || 0).toLocaleString('en-IN')}</p>
                <p><span className="text-slate-500">Existing EMI:</span> ₹{Number(form.existingMonthlyEmi || 0).toLocaleString('en-IN')}</p>
                <p><span className="text-slate-500">Preferred Loan:</span> ₹{Number(form.preferredLoanAmount || 0).toLocaleString('en-IN')}</p>
                <p><span className="text-slate-500">Purpose:</span> {form.loanPurpose}</p>
                <p>
                  <span className="text-slate-500">Signature:</span>{' '}
                  <span className="font-semibold text-blue-700">{user?.signatureStatus || 'Not Uploaded'}</span>
                </p>
              </div>
            </div>

            <label className="flex items-start gap-3 p-4 rounded-xl border border-slate-200 bg-blue-50/40 cursor-pointer">
              <input
                type="checkbox"
                checked={form.confirmed}
                onChange={(e) => setField('confirmed', e.target.checked)}
                className="mt-0.5 w-4 h-4 text-blue-600 rounded border-slate-300"
              />
              <span className="text-xs text-slate-700 leading-relaxed">
                I confirm that all personal, professional, and financial information entered above is accurate and belongs
                to my account. I understand that missing or inaccurate entries will block KYC and loan verification.
              </span>
            </label>
          </div>
        )}

        {/* Navigation Controls */}
        <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-4">
          {step > 1 ? (
            <button
              type="button"
              onClick={() => setStep((s) => Math.max(1, s - 1))}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-300 hover:bg-slate-50 text-slate-700 text-sm font-medium"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>
          ) : (
            <div />
          )}

          {step < 4 ? (
            <button
              type="button"
              onClick={nextStep}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold"
            >
              <span>Continue to Step {step + 1}</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 px-6 py-2.5 rounded-lg bg-[#0A1628] hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-semibold"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{saving ? 'Saving Profile...' : 'Create My Profile'}</span>
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
