import React, { useRef } from "react";
import { Camera, FileUp } from "lucide-react";

/**
 * زرّا اختيار المرفق للجوال: «صوّر الآن» يفتح الكاميرا مباشرة (capture)، و«اختر ملفًا» يفتح منتقي الملفات (صورة أو PDF).
 * capture يتجاوز منتقي الملفات، فلا يُجمع مع PDF في حقل واحد. الشاشة المستخدِمة تمرر الملفات إلى prepareUpload (client/src/lib/uploads.ts)
 * وتعرض رسالة الرفض العربية؛ المكوّن لا يفلتر ولا يُسقط شيئًا.
 */
export function DocumentPickerButtons({
  onFiles,
  cameraTestId,
  fileTestId,
  multiple = false,
  disabled = false,
  cameraButtonRef,
  describedBy,
  className = "grid grid-cols-2 gap-2",
}: {
  onFiles: (files: FileList | null) => void;
  cameraTestId?: string;
  fileTestId?: string;
  multiple?: boolean;
  disabled?: boolean;
  cameraButtonRef?: React.Ref<HTMLButtonElement>;
  describedBy?: string;
  className?: string;
}) {
  const camera = useRef<HTMLInputElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const change = (event: React.ChangeEvent<HTMLInputElement>) => {
    onFiles(event.target.files);
    event.target.value = "";
  };
  return (
    <div className={className}>
      <button
        ref={cameraButtonRef}
        type="button"
        onClick={() => camera.current?.click()}
        disabled={disabled}
        aria-describedby={describedBy}
        className="flex min-h-11 items-center justify-center gap-2 rounded-xl bg-brand-900 px-3 text-sm font-black text-white disabled:cursor-not-allowed disabled:opacity-50"
      >
        <Camera className="h-4 w-4 shrink-0" aria-hidden />
        صوّر الآن
      </button>
      <button
        type="button"
        onClick={() => picker.current?.click()}
        disabled={disabled}
        className="flex min-h-11 items-center justify-center gap-2 rounded-xl border border-brand-300 bg-brand-50 px-3 text-sm font-black text-brand-900 disabled:cursor-not-allowed disabled:opacity-50"
      >
        <FileUp className="h-4 w-4 shrink-0" aria-hidden />
        اختر ملفًا
      </button>
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        data-testid={cameraTestId}
        onChange={change}
        className="hidden"
        tabIndex={-1}
        aria-hidden
      />
      <input
        ref={picker}
        type="file"
        accept="image/*,application/pdf"
        multiple={multiple}
        data-testid={fileTestId}
        onChange={change}
        className="hidden"
        tabIndex={-1}
        aria-hidden
      />
    </div>
  );
}
