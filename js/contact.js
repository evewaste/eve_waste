/* Contact page, form handling */

const form = document.getElementById('contactForm');
const successMsg = document.getElementById('formSuccess');
const errorMsg = document.getElementById('formError');

// Preselect the inquiry type from ?inquiry=... (the product page's spec-request button links here)
const requestedInquiry = new URLSearchParams(window.location.search).get('inquiry');
if (requestedInquiry) {
  const select = document.getElementById('inquiry');
  const isKnownOption = select && [...select.options].some(opt => opt.value === requestedInquiry);
  if (isKnownOption) select.value = requestedInquiry;
}

// A plain shape check (something@something.something), not a full RFC parse.
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Each required field gets a text message under it, tied to the field with
// aria-describedby, so an error is never shown by the red border alone.
function errorFor(field) {
  const id = `${field.id}-error`;
  let el = document.getElementById(id);
  if (!el) {
    el = document.createElement('p');
    el.id = id;
    el.className = 'field-error';
    el.hidden = true;
    field.insertAdjacentElement('afterend', el);
    const describedBy = field.getAttribute('aria-describedby');
    field.setAttribute('aria-describedby', describedBy ? `${describedBy} ${id}` : id);
  }
  return el;
}

function setFieldError(field, message) {
  const el = errorFor(field);
  field.classList.add('is-error');
  field.setAttribute('aria-invalid', 'true');
  el.textContent = message;
  el.hidden = false;
}

function clearFieldError(field) {
  field.classList.remove('is-error');
  field.removeAttribute('aria-invalid');
  const el = document.getElementById(`${field.id}-error`);
  if (el) {
    el.hidden = true;
    el.textContent = '';
  }
}

function checkField(field) {
  const value = field.value.trim();
  if (field.required && !value) return 'This field is required.';
  if (field.type === 'email' && value && !EMAIL_SHAPE.test(value)) {
    return 'Enter an email like name@company.com.';
  }
  return '';
}

if (form) {
  form.addEventListener('submit', async e => {
    e.preventDefault();

    let firstInvalid = null;
    form.querySelectorAll('input[id], select[id], textarea[id]').forEach(field => {
      const message = checkField(field);
      if (message) {
        setFieldError(field, message);
        if (!firstInvalid) firstInvalid = field;
      } else {
        clearFieldError(field);
      }
    });

    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    const submitBtn = form.querySelector('button[type="submit"]');
    const submitLabel = submitBtn.textContent;
    submitBtn.disabled = true;
    submitBtn.textContent = 'Sending...';
    if (errorMsg) errorMsg.classList.remove('is-visible');

    try {
      const res = await fetch('https://api.web3forms.com/submit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(Object.fromEntries(new FormData(form)))
      });
      const data = await res.json();

      // The success state appears only on a confirmed success response, never optimistically.
      if (data.success) {
        submitBtn.style.display = 'none';
        if (successMsg) successMsg.classList.add('is-visible');
        form.reset();
      } else {
        throw new Error(data.message || 'Submission rejected');
      }
    } catch (err) {
      submitBtn.disabled = false;
      submitBtn.textContent = submitLabel;
      if (errorMsg) errorMsg.classList.add('is-visible');
    }
  });

  // Clear a field's error as soon as the visitor edits it
  form.querySelectorAll('input[id], textarea[id], select[id]').forEach(field => {
    field.addEventListener('input', () => clearFieldError(field));
    field.addEventListener('change', () => clearFieldError(field));
  });
}
