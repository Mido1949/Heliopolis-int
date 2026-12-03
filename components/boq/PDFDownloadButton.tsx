import React, { useState } from "react";
import { pdf } from "@react-pdf/renderer";
import { saveAs } from "file-saver";
import { BOQDocument } from "./BOQDocument";
import { Button } from "@/components/ui/button";
import { Download, Loader2 } from "lucide-react";
import { BOQItem, Lead } from "@/types";
import { createClient } from "@/lib/supabase/client";

interface PDFDownloadButtonProps {
  items: BOQItem[];
  subtotal: number;
  yBranchQty?: number;
  yBranchUnitPrice?: number;
  yBranchTotal?: number;
  grandTotal: number;
  discountPercent: number;
  discountAmount?: number;
  discountedTotal?: number;
  dateCreated?: string;
  boqNumber?: string;
  boqSerial?: number;
  createdBy?: string;
  customColumns?: { key: string; label: string }[];
  customer?: Lead;
  variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
  size?: "default" | "sm" | "lg" | "icon";
  className?: string;
  label?: string;
}

export default function PDFDownloadButton({
  variant = "default",
  size = "default",
  className = "w-full h-10",
  label = "Export PDF",
  dateCreated,
  boqNumber,
  boqSerial,
  createdBy,
  ...props
}: PDFDownloadButtonProps) {
  const [loading, setLoading] = useState(false);

  const handleDownload = async () => {
    if (props.items.length === 0) return;
    setLoading(true);
    try {
      const custName = props.customer?.name?.replace(/\s+/g, '_') || props.customer?.company?.replace(/\s+/g, '_') || 'Draft';
      const ref = boqSerial ? `HLX-${boqSerial}` : (boqNumber || 'New');
      const fileName = `Heliomax_BOQ_${ref}_${custName}.pdf`;
      // Pull each unit's description from the price list so the client sees what the model is.
      const descriptions: Record<string, string> = {};
      const models = Array.from(new Set(props.items.map((i) => i.model).filter(Boolean)));
      if (models.length > 0) {
        const { data } = await createClient()
          .from("price_list")
          .select("model, description")
          .in("model", models);
        for (const row of data ?? []) {
          if (row.description) descriptions[row.model] = row.description;
        }
      }
      const blob = await pdf(
        <BOQDocument
          {...props}
          dateCreated={dateCreated}
          boqNumber={boqNumber}
          boqSerial={boqSerial}
          createdBy={createdBy}
          descriptions={descriptions}
        />
      ).toBlob();
      saveAs(blob, fileName);
    } catch (error) {
      console.error("PDF generation failed:", error);
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      alert(`Failed to generate PDF: ${errorMessage}. Please try again.`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      variant={variant}
      size={size}
      className={className}
      disabled={loading || props.items.length === 0}
      onClick={handleDownload}
    >
      {loading ? (
        <Loader2 className={size === "icon" ? "h-4 w-4 animate-spin" : "mr-2 h-4 w-4 animate-spin"} />
      ) : (
        <Download className={size === "icon" ? "h-4 w-4" : "mr-2 h-4 w-4"} />
      )}
      {size !== "icon" && (loading ? "Generating..." : label)}
    </Button>
  );
}
