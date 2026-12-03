import { forwardRef } from "react";

const ToggleSwitch = forwardRef(function ToggleSwitch({ id, children, ...inputProps }, ref) {
  return (
    <label className="toggle-label">
      <span className="toggle-switch">
        <input type="checkbox" id={id} className="toggle-input" ref={ref} {...inputProps} />
        <span className="toggle-slider" />
      </span>
      {children && <span>{children}</span>}
    </label>
  );
});

export default ToggleSwitch;
