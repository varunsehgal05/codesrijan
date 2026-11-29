import { useState } from "react";

interface InfoTooltipProps {
    text: string;
    title?: string;
    align?: "left" | "right";
}

export function InfoTooltip({ text, title, align = "left" }: InfoTooltipProps) {
    const [hovered, setHovered] = useState(false);
    const [pinned, setPinned] = useState(false);
    const open = hovered || pinned;

    return (
        <span
            className="relative inline-flex items-center"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
        >
            <button
                type="button"
                aria-label={title ? `Info: ${title}` : "More information"}
                aria-expanded={open}
                onClick={() => setPinned((prev) => !prev)}
                onFocus={() => setHovered(true)}
                onBlur={() => {
                    setHovered(false);
                    setPinned(false);
                }}
                className="w-5 h-5 rounded-full border-2 border-stark-black bg-pure-white text-stark-black hover:bg-electric-blue hover:text-pure-white focus:bg-electric-blue focus:text-pure-white inline-flex items-center justify-center text-[11px] font-black leading-none cursor-help transition-colors shrink-0"
            >
                i
            </button>
            {open && (
                <div
                    role="tooltip"
                    className={`absolute z-50 top-full mt-2 w-72 max-w-[85vw] bg-stark-black text-pure-white border-2 border-electric-blue p-3 shadow-[4px_4px_0px_0px_rgba(0,53,213,1)] text-left pointer-events-none ${
                        align === "right" ? "right-0" : "left-0"
                    }`}
                >
                    {title && (
                        <div className="text-[10px] font-black uppercase tracking-wider text-electric-blue mb-1">
                            {title}
                        </div>
                    )}
                    <p className="text-xs font-sans font-medium leading-relaxed text-zinc-100">
                        {text}
                    </p>
                </div>
            )}
        </span>
    );
}
