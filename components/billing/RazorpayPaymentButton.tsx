"use client";

import { useEffect, useRef } from "react";

const BUTTON_ID = "pl_UBEw8WmEOTnmW3";
const SCRIPT_SRC = "https://checkout.razorpay.com/v1/payment-button.js";

/**
 * Embeds the Razorpay Payment Button widget. The script is loaded once and
 * the button is rendered inside a <form> as Razorpay requires.
 */
export default function RazorpayPaymentButton() {
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const form = formRef.current;
    if (!form) return;

    // Avoid double-injecting if the component remounts.
    if (form.querySelector("script")) return;

    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.setAttribute("data-payment_button_id", BUTTON_ID);
    script.async = true;
    form.appendChild(script);
  }, []);

  return <form ref={formRef} />;
}
