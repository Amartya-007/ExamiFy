"use client";

// ============================================================================
// Imports
// ============================================================================

import * as Dialog from "@radix-ui/react-dialog";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { UserPlus, X } from "lucide-react";

// UI Components
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";

// API and Types
import { adminAddUser } from "@/lib/billing/client";
import type { RoleOption } from "@/lib/admin-roles";


// ============================================================================
// Component Types
// ============================================================================

interface AddUserButtonProps {
    roles: RoleOption[];
    onCreated: () => void;
}

type AccountStatus = "active" | "suspended";


// ============================================================================
// Add User Button Component
// ============================================================================

export default function AddUserButton({
    roles,
    onCreated,
}: AddUserButtonProps) {

    // ========================================================================
    // State Management
    // ========================================================================

    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [role, setRole] = useState("");
    const [status, setStatus] = useState<AccountStatus>("active");


    // ========================================================================
    // Derived Values
    // ========================================================================

    // Only display roles that the administrator is permitted to assign.
    const assignableRoles = (roles ?? []).filter(
    (item) => item.assignable
  );

    // ========================================================================
    // Form Submission Handler
    // ========================================================================

    async function submit(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();

        // Prevent duplicate submissions.
        if (busy) return;

        const form = event.currentTarget;
        const data = new FormData(form);

        // Safely retrieve form field values.
        const field = (key: string) => String(data.get(key) ?? "");

        setBusy(true);
        setError("");

        try {
            // Send the staff invitation through the existing admin API.
            await adminAddUser({
                name: field("name"),
                email: field("email"),
                role,
                status,
                employeeId: field("employeeId"),
                department: field("department"),
                reason: field("reason"),
            });

            // Reset the form after successful submission.
            form.reset();
            setRole("");
            setStatus("active");

            // Close the invitation dialog.
            setOpen(false);

            // Refresh the parent component's user list.
            onCreated();

            // Display success notification.
            toast.success("Setup invitation sent.");

        } catch (cause) {
            // Display API or unexpected errors.
            setError(
                cause instanceof Error
                    ? cause.message
                    : "Could not send the invitation."
            );

        } finally {
            // Restore the submission state.
            setBusy(false);
        }
    }


    // ========================================================================
    // Dialog Rendering
    // ========================================================================

    return (
        <Dialog.Root
            open={open}
            onOpenChange={(next) => {
                // Prevent closing the dialog during submission.
                if (busy) return;

                setOpen(next);
                setError("");
            }}
        >

            {/* ============================================================= */}
            {/* Add User Trigger                                              */}
            {/* ============================================================= */}

            <Dialog.Trigger asChild>
                <Button>
                    <UserPlus />
                    Add user
                </Button>
            </Dialog.Trigger>


            <Dialog.Portal>

                {/* ========================================================= */}
                {/* Background Overlay                                        */}
                {/* ========================================================= */}

                <Dialog.Overlay
                    className="
                        fixed inset-0 z-50
                        bg-[oklch(0.1_0.04_270/0.45)]
                        backdrop-blur-[2px]
                        data-[state=open]:animate-in
                        data-[state=open]:fade-in-0
                    "
                />


                {/* ========================================================= */}
                {/* Dialog Container                                          */}
                {/*                                                           */}
                {/* Hide the scrollbar across supported browsers while       */}
                {/* preserving scroll functionality on smaller screens.       */}
                {/* ========================================================= */}

                <Dialog.Content
                    className="
                        fixed top-1/2 left-1/2 z-50
                        w-[min(94vw,36rem)]
                        max-h-[95dvh]
                        -translate-x-1/2
                        -translate-y-1/2

                        overflow-y-auto
                        overscroll-contain
                        [scrollbar-width:none]
                        [&::-webkit-scrollbar]:hidden

                        rounded-2xl
                        border
                        bg-popover
                        p-5
                        shadow-2xl
                        outline-none

                        data-[state=open]:animate-in
                        data-[state=open]:fade-in-0

                        sm:p-6
                    "
                >

                    {/* ===================================================== */}
                    {/* Dialog Header                                         */}
                    {/* ===================================================== */}

                    <div className="flex items-start justify-between gap-4">

                        <div>
                            <Dialog.Title
                                className="
                                    text-lg
                                    font-semibold
                                    tracking-[-0.02em]
                                "
                            >
                                Invite a staff member
                            </Dialog.Title>

                            <Dialog.Description
                                className="mt-1 text-sm text-muted-foreground"
                            >
                                Examify will email a secure setup link so they
                                can choose their own password.
                            </Dialog.Description>
                        </div>

                        {/* Close Dialog Button */}
                        <Dialog.Close asChild>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="Close invitation form"
                            >
                                <X />
                            </Button>
                        </Dialog.Close>

                    </div>


                    {/* ===================================================== */}
                    {/* Staff Invitation Form                                 */}
                    {/* ===================================================== */}

                    <form
                        className="mt-5 grid gap-4"
                        onSubmit={submit}
                    >

                        {/* Full Name */}

                        <label className="grid gap-1.5 text-sm font-medium">
                            Full name

                            <Input
                                name="name"
                                minLength={2}
                                maxLength={80}
                                required
                            />
                        </label>


                        {/* Email Address */}

                        <label className="grid gap-1.5 text-sm font-medium">
                            Email address

                            <Input
                                name="email"
                                type="email"
                                maxLength={254}
                                required
                            />
                        </label>


                        {/* Role Selection */}

                        <div className="grid gap-1.5 text-sm font-medium">

                            <label htmlFor="invite-role">
                                Role
                            </label>

                            <Select
                                value={role}
                                onValueChange={setRole}
                                required
                            >
                                <SelectTrigger
                                    id="invite-role"
                                    aria-label="Role"
                                >
                                    <SelectValue placeholder="Select a role" />
                                </SelectTrigger>

                                <SelectContent>
                                    {assignableRoles.map((item) => (
                                        <SelectItem
                                            key={item.id}
                                            value={item.id}
                                        >
                                            {item.name}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>

                        </div>


                        {/* Account Status Selection */}

                        <div className="grid gap-1.5 text-sm font-medium">

                            <label htmlFor="invite-status">
                                Account status
                            </label>

                            <Select
                                value={status}
                                onValueChange={(value) =>
                                    setStatus(value as AccountStatus)
                                }
                            >
                                <SelectTrigger
                                    id="invite-status"
                                    aria-label="Account status"
                                >
                                    <SelectValue />
                                </SelectTrigger>

                                <SelectContent>
                                    <SelectItem value="active">
                                        Active
                                    </SelectItem>

                                    <SelectItem value="suspended">
                                        Blocked
                                    </SelectItem>
                                </SelectContent>
                            </Select>

                        </div>


                        {/* ================================================= */}
                        {/* Additional Employee Information                    */}
                        {/* ================================================= */}

                        <div className="grid gap-4 sm:grid-cols-2">

                            {/* Employee ID */}

                            <label className="grid gap-1.5 text-sm font-medium">
                                Employee ID

                                <span className="font-normal text-muted-foreground">
                                    Optional
                                </span>

                                <Input
                                    name="employeeId"
                                    maxLength={80}
                                />
                            </label>


                            {/* Department */}

                            <label className="grid gap-1.5 text-sm font-medium">
                                Department

                                <span className="font-normal text-muted-foreground">
                                    Optional
                                </span>

                                <Input
                                    name="department"
                                    maxLength={80}
                                />
                            </label>

                        </div>


                        {/* Invitation Reason */}

                        <label className="grid gap-1.5 text-sm font-medium">
                            Reason

                            <span className="font-normal text-muted-foreground">
                                Optional
                            </span>

                            <Input
                                name="reason"
                                maxLength={500}
                                placeholder="Staff onboarding"
                            />
                        </label>


                        {/* ================================================= */}
                        {/* Error Message                                      */}
                        {/* ================================================= */}

                        {error && (
                            <p
                                role="alert"
                                className="
                                    rounded-lg
                                    bg-destructive-soft
                                    px-3
                                    py-2
                                    text-sm
                                    text-destructive
                                "
                            >
                                {error}
                            </p>
                        )}


                        {/* ================================================= */}
                        {/* Dialog Footer and Actions                          */}
                        {/* ================================================= */}

                        <div className="flex justify-end gap-2 border-t pt-4">

                            {/* Close Button */}

                            <Dialog.Close asChild>
                                <Button
                                    type="button"
                                    variant="outline"
                                    disabled={busy}
                                >
                                    Close
                                </Button>
                            </Dialog.Close>


                            {/* Send Invitation Button */}

                            <Button
                                disabled={
                                    busy ||
                                    !role ||
                                    !assignableRoles.length
                                }
                            >
                                <UserPlus />

                                {busy
                                    ? "Sending invitation…"
                                    : "Send invitation"}
                            </Button>

                        </div>

                    </form>

                </Dialog.Content>

            </Dialog.Portal>

        </Dialog.Root>
    );
}