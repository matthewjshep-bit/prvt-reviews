// BuyersPage.jsx — More → Buyers: everyone we sell deals to, and bringing new
// ones in. The list is Dispositions.jsx; the import opens in its place.

import React, { useState } from "react";
import { ChevronLeft } from "lucide-react";
import Dispositions from "./Dispositions.jsx";
import DispoImport from "./DispoImport.jsx";
import { BTN } from "./ui.jsx";

export default function BuyersPage() {
  const [importing, setImporting] = useState(false);
  if (!importing) return <Dispositions onImport={() => setImporting(true)} />;
  return (
    <div className="space-y-4">
      <button type="button" className={BTN} onClick={() => setImporting(false)}><ChevronLeft size={13} aria-hidden="true" /> Back to buyers</button>
      <DispoImport />
    </div>
  );
}
