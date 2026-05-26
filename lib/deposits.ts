import {
  collection,
  addDoc,
  updateDoc,
  doc,
  getDoc,
  getDocs,
  setDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
} from 'firebase/firestore'
import { db } from './firebase'

export type DepositStatus =
  | 'pending_payment'
  | 'awaiting_confirmation'
  | 'confirmed'
  | 'rejected'
  | 'expired'

export interface DepositRecord {
  id: string
  userId: string
  userEmail: string
  userName: string
  cryptoSymbol: string
  cryptoAmount: number
  usdAmount: number
  network: string
  walletAddress: string
  status: DepositStatus
  createdAt: string
  expiresAt: string
  confirmedByUserAt?: string
  reviewedAt?: string
  adminNote?: string
}

export interface UserBalance {
  userId: string
  usdBalance: number
  holdings: Record<string, number>
  transactions: Array<{
    id: string
    type: string
    amount: number
    crypto?: string
    cryptoAmount?: number
    toAddress?: string
    date: string
  }>
  updatedAt: string
}

const COL     = 'deposits'
const BAL_COL = 'balances'

// ── Get user balance from Firestore ─────────────────────────────────────────
export async function getUserBalance(userId: string): Promise<UserBalance | null> {
  if (!db) return null
  const snap = await getDoc(doc(db, BAL_COL, userId))
  if (!snap.exists()) return null
  return snap.data() as UserBalance
}

// ── Save user balance to Firestore ───────────────────────────────────────────
export async function saveUserBalance(balance: UserBalance): Promise<void> {
  if (!db) throw new Error('Firestore not initialised')
  await setDoc(doc(db, BAL_COL, balance.userId), {
    ...balance,
    updatedAt: new Date().toISOString(),
  })
}

// ── Create a new deposit request ─────────────────────────────────────────────
export async function createDepositRequest(data: Omit<DepositRecord, 'id'>): Promise<string> {
  if (!db) throw new Error('Firestore not initialised')
  const ref = await addDoc(collection(db, COL), {
    ...data,
    _createdAt: serverTimestamp(),
  })
  return ref.id
}

// ── User clicked "I Have Deposited" ──────────────────────────────────────────
export async function markUserDeposited(depositId: string): Promise<void> {
  if (!db) throw new Error('Firestore not initialised')
  await updateDoc(doc(db, COL, depositId), {
    status: 'awaiting_confirmation',
    confirmedByUserAt: new Date().toISOString(),
  })
}

// ── Admin: confirm deposit — credits user balance in Firestore ───────────────
export async function adminConfirmDeposit(depositId: string, note?: string): Promise<void> {
  if (!db) throw new Error('Firestore not initialised')

  const depSnap = await getDoc(doc(db, COL, depositId))
  if (!depSnap.exists()) throw new Error('Deposit not found')
  const dep = { id: depSnap.id, ...depSnap.data() } as DepositRecord

  const reviewedAt = new Date().toISOString()

  // Mark deposit as confirmed
  await updateDoc(doc(db, COL, depositId), {
    status: 'confirmed',
    reviewedAt,
    adminNote: note ?? '',
  })

  // Credit the user's balance in Firestore
  const balSnap = await getDoc(doc(db, BAL_COL, dep.userId))
  const existing: UserBalance = balSnap.exists()
    ? (balSnap.data() as UserBalance)
    : {
        userId: dep.userId,
        usdBalance: 0,
        holdings: {},
        transactions: [],
        updatedAt: reviewedAt,
      }

  // Credit holdings
  const sym = dep.cryptoSymbol
  const newHoldings = { ...existing.holdings }
  newHoldings[sym] = (newHoldings[sym] || 0) + dep.cryptoAmount

  // Credit USD balance
  const newBalance = (existing.usdBalance || 0) + dep.usdAmount

  // Add transaction
  const newTx = {
    id: dep.id,
    type: 'deposit',
    amount: dep.usdAmount,
    crypto: sym,
    cryptoAmount: dep.cryptoAmount,
    date: reviewedAt,
  }
  const newTransactions = [newTx, ...(existing.transactions || [])]

  await setDoc(doc(db, BAL_COL, dep.userId), {
    userId: dep.userId,
    usdBalance: newBalance,
    holdings: newHoldings,
    transactions: newTransactions,
    updatedAt: reviewedAt,
  })
}

// ── Admin: reject deposit ────────────────────────────────────────────────────
export async function adminRejectDeposit(depositId: string, note?: string): Promise<void> {
  if (!db) throw new Error('Firestore not initialised')
  await updateDoc(doc(db, COL, depositId), {
    status: 'rejected',
    reviewedAt: new Date().toISOString(),
    adminNote: note ?? '',
  })
}

// ── Mark as expired ──────────────────────────────────────────────────────────
export async function markDepositExpired(depositId: string): Promise<void> {
  if (!db) throw new Error('Firestore not initialised')
  await updateDoc(doc(db, COL, depositId), { status: 'expired' })
}

// ── Get deposits for a specific user ─────────────────────────────────────────
export async function getUserDeposits(userId: string): Promise<DepositRecord[]> {
  if (!db) throw new Error('Firestore not initialised')
  const q = query(
    collection(db, COL),
    where('userId', '==', userId),
    orderBy('createdAt', 'desc')
  )
  const snap = await getDocs(q)
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as DepositRecord))
}

// ── Admin: get ALL deposits ───────────────────────────────────────────────────
export async function getAllDeposits(): Promise<DepositRecord[]> {
  if (!db) throw new Error('Firestore not initialised')
  const q = query(collection(db, COL), orderBy('createdAt', 'desc'))
  const snap = await getDocs(q)
  return snap.docs.map(d => ({ id: d.id, ...d.data() } as DepositRecord))
}

// ── Helpers ───────────────────────────────────────────────────────────────────
export function isExpired(deposit: DepositRecord): boolean {
  return new Date() > new Date(deposit.expiresAt)
}

export function timeLeft(deposit: DepositRecord): number {
  return Math.max(0, new Date(deposit.expiresAt).getTime() - Date.now())
}
