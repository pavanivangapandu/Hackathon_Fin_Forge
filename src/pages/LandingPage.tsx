import React from 'react';
import {
  ArrowRight,
  Blocks,
  BrainCircuit,
  CheckCircle2,
  FileCode2,
  Fingerprint,
  HardDrive,
  Lock,
  Scale,
  ShieldCheck,
} from 'lucide-react';
import { useAuth, defaultRouteForRole } from '../context/AuthContext';
import { LanguageSelector } from '../components/LanguageSelector';

export function LandingPage() {
  const { user, navigate, t } = useAuth();

  return (
    <div className="min-h-screen bg-white text-slate-900">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="border-b border-slate-200 bg-white/95 sticky top-0 z-30 backdrop-blur-sm">
        <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            onClick={(e) => {
              e.preventDefault();
              navigate('landing');
            }}
            className="flex items-center gap-2 font-display text-xl font-bold tracking-tight text-[#0A1628] whitespace-nowrap shrink-0"
          >
            <Scale className="w-5 h-5 text-blue-600 shrink-0" />
            <span>FinTrust</span>
          </a>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-slate-600">
            <a href="#how-it-works" className="hover:text-[#0A1628] transition-colors whitespace-nowrap shrink-0">
              How It Works
            </a>
            <a href="#technologies" className="hover:text-[#0A1628] transition-colors whitespace-nowrap shrink-0">
              Core Stack
            </a>
            <a href="#security" className="hover:text-[#0A1628] transition-colors whitespace-nowrap shrink-0">
              Security Model
            </a>
            <button
              type="button"
              onClick={() => navigate(user ? defaultRouteForRole(user.role, user.profileStatus) : 'login')}
              className="hover:text-[#0A1628] transition-colors whitespace-nowrap shrink-0"
            >
              {user ? 'Open Workspace' : t('landing.signIn')}
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <LanguageSelector />
            <button
              type="button"
              onClick={() => navigate(user ? defaultRouteForRole(user.role, user.profileStatus) : 'register')}
              className="px-4 py-2 rounded-lg bg-[#0A1628] hover:bg-blue-700 text-white text-sm font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              {user ? 'Go to Dashboard' : t('landing.getStarted')}
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section id="top" className="bg-[#0A1628] text-white">
        <div className="max-w-7xl mx-auto px-6 py-16 lg:py-24 grid lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center">
            <p className="text-sm font-medium text-blue-300 mb-4">
              AI Underwriting · Smart Contracts · Cryptographic Auditability
            </p>
            <h1 className="font-display text-4xl sm:text-5xl lg:text-[54px] font-bold leading-[1.08] tracking-tight text-white headline-balance">
              {t('landing.heroTitle')}
            </h1>
            <p className="mt-6 text-base sm:text-lg text-slate-300 leading-relaxed max-w-xl">
              {t('landing.heroSubtitle')}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-4">
              <button
                type="button"
                onClick={() => navigate(user ? defaultRouteForRole(user.role) : 'register')}
                className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm transition-colors whitespace-nowrap shrink-0"
              >
                <span>{user ? 'Enter FinTrust Workspace' : 'Register Borrower or Lender'}</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => navigate('login')}
                className="px-5 py-3 rounded-lg border border-slate-600 hover:border-slate-400 text-slate-100 font-medium text-sm transition-colors whitespace-nowrap shrink-0"
              >
                Sign In with Demo Account
              </button>
            </div>
          </div>

          <div className="lg:col-span-6 flex">
            <div className="w-full rounded-xl overflow-hidden border border-slate-700/70 bg-slate-900 min-h-[280px] relative">
              <img
                src="/src/assets/images/hero_fintrust_architecture_1797571711507.jpg"
                alt="FinTrust modern institutional banking headquarters"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0A1628]/80 via-transparent to-transparent pointer-events-none" />
              <div className="absolute bottom-5 left-5 right-5 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-200">
                <span>FinTrustLoanManager.sol · Random Forest Ensemble</span>
                <span className="font-mono text-blue-300">SHA-256 + CIDv1 Verified</span>
              </div>
            </div>
          </div>
        </div>

        {/* Full-width 4-column proof strip below hero split */}
        <div className="border-t border-slate-800 bg-[#07101F]">
          <div className="max-w-7xl mx-auto px-6 py-7 grid grid-cols-2 lg:grid-cols-4 gap-6">
            <div>
              <p className="text-xs text-slate-400">ML Training Dataset</p>
              <p className="font-mono text-xl font-semibold text-white mt-1 tabular-nums">1,200 Samples</p>
              <p className="text-xs text-slate-400 mt-0.5">80/20 stratified evaluation</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Contract Invariants</p>
              <p className="font-mono text-xl font-semibold text-white mt-1 tabular-nums">6 Core Rules</p>
              <p className="text-xs text-slate-400 mt-0.5">Compiled via Solidity ^0.8.20</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Ledger Integrity</p>
              <p className="font-mono text-xl font-semibold text-white mt-1 tabular-nums">SHA-256 Chain</p>
              <p className="text-xs text-slate-400 mt-0.5">ECDSA signed block seals</p>
            </div>
            <div>
              <p className="text-xs text-slate-400">Agreement Storage</p>
              <p className="font-mono text-xl font-semibold text-white mt-1 tabular-nums">IPFS CIDv1</p>
              <p className="text-xs text-slate-400 mt-0.5">Content-addressed PDF proof</p>
            </div>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="py-20 bg-slate-50 border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6">
          <div className="max-w-2xl">
            <h2 className="font-display text-3xl font-bold text-slate-900 headline-balance">
              Complete borrower-to-repayment lifecycle in four auditable stages.
            </h2>
            <p className="mt-3 text-slate-600">
              Every action across borrower onboarding, risk scoring, disbursement, and repayment produces cryptographic
              evidence verifiable by any auditor.
            </p>
          </div>

          <div className="mt-12 grid md:grid-cols-2 lg:grid-cols-4 gap-6">
            {[
              {
                num: '01. Identity & Application',
                desc: 'Borrowers register to receive a decentralized identifier (DID) and signed credential without exposing sensitive national IDs, then submit financial parameters.',
              },
              {
                num: '02. Explainable ML Scoring',
                desc: 'A 15-tree Random Forest classifier evaluates Debt-to-Income load, repayment history, and stability to classify Low, Medium, or High risk with clear feature drivers.',
              },
              {
                num: '03. Smart Contract & IPFS',
                desc: 'Lenders review risk scores, record approval reasons, trigger Solidity-enforced disbursement, and anchor the generated PDF loan agreement to an IPFS CID.',
              },
              {
                num: '04. Repayment & Audit',
                desc: 'Every repayment updates the smart contract balance and appends a SHA-256 hash-linked block so auditors can run live tamper detection across the chain.',
              },
            ].map((item) => (
              <div key={item.num} className="bg-white border border-slate-200 rounded-xl p-6">
                <h3 className="font-display text-base font-bold text-[#0A1628]">{item.num}</h3>
                <p className="mt-3 text-sm text-slate-600 leading-relaxed">{item.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Five Mandatory Technologies */}
      <section id="technologies" className="py-20 bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-6">
          <div className="max-w-2xl">
            <h2 className="font-display text-3xl font-bold text-slate-900 headline-balance">
              Five integrated trust technologies working as one lending engine.
            </h2>
            <p className="mt-3 text-slate-600">
              Built for end-to-end execution rather than isolated mockups—each layer writes verifiable state to the next.
            </p>
          </div>

          <div className="mt-12 grid md:grid-cols-6 gap-6">
            <div className="md:col-span-3 border border-slate-200 rounded-xl p-7 bg-slate-50/70">
              <BrainCircuit className="w-6 h-6 text-blue-600 mb-4" />
              <h3 className="font-display text-lg font-bold text-slate-900">
                1. Artificial Intelligence & Machine Learning
              </h3>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Trained in-process Random Forest classifier over 1,200 synthetic financial records with 80/20 evaluation,
                confusion matrix reporting, and non-sensitive feature attribution explaining every risk prediction.
              </p>
            </div>

            <div className="md:col-span-3 border border-slate-200 rounded-xl p-7 bg-slate-50/70">
              <Blocks className="w-6 h-6 text-blue-600 mb-4" />
              <h3 className="font-display text-lg font-bold text-slate-900">
                2. Tamper-Evident Blockchain Ledger
              </h3>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Append-only SHA-256 hash-linked ledger sealing registration, loan applications, AI assessments,
                approvals, disbursements, and repayments with live tamper simulation and integrity verification.
              </p>
            </div>

            <div className="md:col-span-2 border border-slate-200 rounded-xl p-6 bg-white">
              <FileCode2 className="w-6 h-6 text-blue-600 mb-4" />
              <h3 className="font-display text-base font-bold text-slate-900">3. Solidity Smart Contracts</h3>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Compiled FinTrustLoanManager.sol contract enforcing approval-before-disbursement, single disbursement,
                and strict outstanding-balance repayment limits.
              </p>
            </div>

            <div className="md:col-span-2 border border-slate-200 rounded-xl p-6 bg-white">
              <Fingerprint className="w-6 h-6 text-blue-600 mb-4" />
              <h3 className="font-display text-base font-bold text-slate-900">4. Digital Identity & RBAC</h3>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                JWT authentication, role-based access control for Borrower, Lender, and Auditor, plus ECDSA-signed
                verifiable identity credentials.
              </p>
            </div>

            <div className="md:col-span-2 border border-slate-200 rounded-xl p-6 bg-white">
              <HardDrive className="w-6 h-6 text-blue-600 mb-4" />
              <h3 className="font-display text-base font-bold text-slate-900">5. Decentralized IPFS Storage</h3>
              <p className="mt-2 text-sm text-slate-600 leading-relaxed">
                Generates PDF loan agreements, computes authentic IPFS CIDv1 identifiers, supports Pinata or local
                content-addressed retrieval, and binds CIDs to loans.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Security & Transparency */}
      <section id="security" className="py-20 bg-slate-50">
        <div className="max-w-7xl mx-auto px-6 grid lg:grid-cols-12 gap-10 items-center">
          <div className="lg:col-span-7">
            <h2 className="font-display text-3xl font-bold text-slate-900 headline-balance">
              Privacy-respecting underwriting and zero-trust audit verification.
            </h2>
            <p className="mt-4 text-slate-600 leading-relaxed">
              FinTrust intentionally excludes Aadhaar, PAN, bank account numbers, and demographic attributes from both
              identity registration and ML credit scoring. Financial trustworthiness is evaluated strictly from
              cash-flow ratios and verifiable repayment behavior.
            </p>
            <div className="mt-6 grid sm:grid-cols-2 gap-4 text-sm text-slate-700">
              {[
                'Scrypt-salted password hashing & in-memory JWT sessions',
                'Role-enforced API permissions for every mutation',
                'Cryptographic ECDSA Verifiable Credential signatures',
                'Instant SHA-256 chain recomputation for tamper detection',
              ].map((point) => (
                <div key={point} className="flex items-start gap-2.5">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  <span>{point}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 bg-[#0A1628] text-white rounded-xl p-8 border border-slate-800">
            <div className="flex items-center gap-3 text-blue-300 text-sm font-medium">
              <ShieldCheck className="w-5 h-5" />
              <span>Ready to test the full loan lifecycle?</span>
            </div>
            <h3 className="font-display text-2xl font-bold mt-3">
              Run the end-to-end borrowing &amp; audit demo.
            </h3>
            <p className="mt-2 text-sm text-slate-300 leading-relaxed">
              Register a fresh borrower account or sign in instantly with seeded Institutional Lender and Compliance
              Auditor credentials.
            </p>
            <div className="mt-6 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={() => navigate('register')}
                className="px-5 py-2.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-sm font-semibold transition-colors whitespace-nowrap"
              >
                Register Borrower
              </button>
              <button
                type="button"
                onClick={() => navigate('login')}
                className="px-5 py-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-white text-sm font-medium transition-colors whitespace-nowrap"
              >
                Demo Sign In
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="bg-white border-t border-slate-200 py-8">
        <div className="max-w-7xl mx-auto px-6 flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-2">
            <Lock className="w-3.5 h-3.5 text-slate-400" />
            <span>FinTrust Smart Lending Platform · Local Test Blockchain & Content-Addressed IPFS Environment</span>
          </div>
          <div className="flex items-center gap-6">
            <button type="button" onClick={() => navigate('login')} className="hover:text-slate-900">
              Sign In
            </button>
            <button type="button" onClick={() => navigate('register')} className="hover:text-slate-900">
              Register
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
