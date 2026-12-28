import React from "react";
import { useAuth } from "@/_core/hooks/useAuth";
import { type Permission, hasAnyPermission } from "@shared/permissions";
import ApplicantApplicationView from "./ApplicantApplicationView";
import StaffApplicationView from "./StaffApplicationView";

/** صلاحيات القراءة الكاملة للموظف (نطاق دراسة الحالة أو اللجنة أو الكل)؛ الخادم يحدد النطاق الفعلي لكل طلب. */
const STAFF_READ_PERMISSIONS: readonly Permission[] = [
  "application.read.casework",
  "application.read.committee",
  "application.read.all",
];

/**
 * صفحة الطلب (/application/:id) موجّه فقط: من يحمل قراءة الموظف يرى StaffApplicationView
 * وغيره (المتقدم ومدخل الطلب بالنيابة ومن لا يملك القراءة) يرى ApplicantApplicationView، فيعمل المساران بالتوازي.
 * التوجيه بحسب صلاحية القراءة لا بحسب اسم الدور.
 */
export default function ApplicationDetail() {
  const { user } = useAuth();
  return hasAnyPermission(user, STAFF_READ_PERMISSIONS) ? (
    <StaffApplicationView />
  ) : (
    <ApplicantApplicationView />
  );
}
