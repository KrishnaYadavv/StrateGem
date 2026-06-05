const API_BASE = 'http://localhost:5000';

    const mainBox = document.getElementById('mainBox');
    const adminCheckbox = document.getElementById('admin-login');
    const userToggle = document.getElementById('User-login');

    const loginCard = document.getElementById('loginCard');
    const registerCard = document.getElementById('registerCard');

    const goToRegisterBtn = document.getElementById('goToRegister');
    const goToLoginBtn = document.getElementById('goToLogin');

    const loginBtn = document.getElementById('loginBtn');
    const loginUserId = document.getElementById('loginUserId');
    const loginPassword = document.getElementById('user-password');

    const registerBtn = document.getElementById('registerBtn');
    const regUserId = document.getElementById('regUserId');
    const regPassword = document.getElementById('regPassword');
    const regPasswordConfirm = document.getElementById('regPasswordConfirm');
    const regRole = document.getElementById('regRole');
    const regEmail = document.getElementById('regEmail');

    const adminLoginBtn = document.getElementById('adminLoginBtn');
    const adminId = document.getElementById('adminId');
    const adminPassword = document.getElementById('admin-password');

    // toast helper (non-blocking notifications)
    const toastWrap = document.getElementById('toast-wrap');
    function showMsg(msg, opts = {}) {
      const type = opts.type || 'info';
      const timeout = typeof opts.timeout === 'number' ? opts.timeout : 3500;
      const id = 't' + Date.now() + Math.floor(Math.random()*999);

      const toast = document.createElement('div');
      toast.className = 'toast ' + (type === 'error' ? 'error' : type === 'success' ? 'success' : '');
      toast.id = id;
      toast.innerHTML = `
        <div class="icon">${type === 'error' ? '✖' : type === 'success' ? '✓' : 'i'}</div>
        <div class="text">${msg}</div>
        <button class="close" aria-label="Close">&times;</button>
      `;
      toastWrap.appendChild(toast);

      requestAnimationFrame(() => toast.classList.add('show'));
      toast.querySelector('.close').addEventListener('click', () => closeToast(id));

      const t = setTimeout(() => closeToast(id), timeout);

      function closeToast(id) {
        const el = document.getElementById(id);
        if (!el) return;
        el.classList.remove('show');
        setTimeout(() => {
          if (el.parentNode) el.parentNode.removeChild(el);
        }, 260);
        clearTimeout(t);
      }
    }

    function showLogin() {
      loginCard.style.display = "block";
      registerCard.style.display = "none";
    }
    function showRegister() {
      loginCard.style.display = "none";
      registerCard.style.display = "block";
    }

    if (goToRegisterBtn) goToRegisterBtn.addEventListener("click", showRegister);
    if (goToLoginBtn) goToLoginBtn.addEventListener("click", showLogin);

    const adminLinkVisual = document.getElementById('adminLinkVisual');
    if (adminLinkVisual) {
      adminLinkVisual.addEventListener('click', () => {
        if (adminCheckbox) {
          adminCheckbox.checked = true;
          const ev = new Event('change', { bubbles: true });
          adminCheckbox.dispatchEvent(ev);
        } else {
          mainBox.classList.add('admin-active');
        }
      });
    }

    const continueAsUser = document.getElementById('continueAsUser');
    if (continueAsUser) {
      continueAsUser.addEventListener('click', () => {
        if (userToggle) {
          userToggle.checked = true;
          const ev = new Event('change', { bubbles: true });
          userToggle.dispatchEvent(ev);
        } else {
          mainBox.classList.remove('admin-active');
        }
      });
    }

    if (adminCheckbox) {
      adminCheckbox.addEventListener('change', () => {
        if (adminCheckbox.checked){
          mainBox.classList.add('admin-active');
          setTimeout(() => adminCheckbox.checked = false, 100);
        }
      });
    }

    if (userToggle) {
      userToggle.addEventListener('change', () => {
        if (userToggle.checked){
          mainBox.classList.remove('admin-active');
          setTimeout(() => userToggle.checked = false, 100);
        }
      });
    }

    function togglePasswordVisibility(id) {
      const f = document.getElementById(id);
      if (!f) return;
      f.type = (f.type === 'password') ? 'text' : 'password';
    }
    window.togglePasswordVisibility = togglePasswordVisibility;
    function setupEnterKeySupport() {
      const inputs = document.querySelectorAll('input');
      inputs.forEach(input => {
        input.addEventListener('keypress', (e) => {
          if (e.key === 'Enter') {
            if (mainBox.classList.contains('admin-active')) {
              adminLoginBtn.click();
            } else if (registerCard.style.display === 'block') {
              registerBtn.click();
            } else {
              loginBtn.click();
            }
          }
        });
      });
    }

    if (registerBtn) registerBtn.addEventListener('click', async () => {
      const userId = regUserId.value.trim();
      const password = regPassword.value;
      const confirm = regPasswordConfirm.value;
      const role = regRole.value || 'user';
      const email = regEmail.value.trim() || null;

      if (!userId || !password) { 
        showMsg('Please enter a username and password', { type: 'error' }); 
        return; 
      }
      if (password.length < 6) { 
        showMsg('Password must be at least 6 characters', { type: 'error' }); 
        return; 
      }
      if (password !== confirm) { 
        showMsg('Passwords do not match', { type: 'error' }); 
        return; 
      }

      try {
        const res = await fetch(API_BASE + '/api/register', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ userId, password, role, email })
        });
        const data = await res.json();
        if (!res.ok) { 
          showMsg('Register failed: ' + (data.error || JSON.stringify(data)), { type: 'error' }); 
          return; 
        }
        showMsg('Registered successfully! You can now log in.', { type: 'success' });
        regUserId.value = ''; 
        regPassword.value = ''; 
        regPasswordConfirm.value = '';
        regEmail.value = '';
        showLogin();
      } catch (err) {
        console.error(err);
        showMsg('Network or server error while registering', { type: 'error' });
      }
    });

    if (loginBtn) loginBtn.addEventListener('click', async () => {
      const userId = loginUserId.value.trim();
      const password = loginPassword.value;
      if (!userId || !password) { 
        showMsg('Please enter your username and password', { type: 'error' }); 
        return; 
      }
      try {
        const res = await fetch(API_BASE + '/api/login', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ userId, password })
        });
        const data = await res.json();
        if (!res.ok) { 
          showMsg('Login failed: ' + (data.error || JSON.stringify(data)), { type: 'error' }); 
          return; 
        }
        
        if (data.user.role === 'admin') {
            mainBox.classList.add('admin-active');
            showMsg('Please use the dedicated "Log in as Administrator" link.', { type: 'error' });
            return; 
        }

        localStorage.setItem('token', data.token);
        localStorage.setItem('userId', data.user.userId);
        localStorage.setItem('role', data.user.role);
        
        showMsg('Login successful! Welcome ' + (data.user?.userId || userId), { type: 'success' });

        window.location.href = 'user-dashboard.html';
        
      } catch (err) {
        console.error(err);
        showMsg('Network or server error while logging in', { type: 'error' });
      }
    });

    if (adminLoginBtn) {
      adminLoginBtn.addEventListener('click', async () => {
        const userId = adminId.value.trim();
        const password = adminPassword.value;
        if (!userId || !password) { 
          showMsg('Enter admin id and password', { type: 'error' }); 
          return; 
        }
        try {
          const res = await fetch(API_BASE + '/api/login', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ userId, password })
          });
          const data = await res.json();
          if (!res.ok) { 
            showMsg('Admin login failed: ' + (data.error || JSON.stringify(data)), { type: 'error' }); 
            return; 
          }
          if (data.user && data.user.role !== 'admin') {
            showMsg('This account is not an admin', { type: 'error' });
            return;
          }

          localStorage.setItem('token', data.token);
          localStorage.setItem('role', 'admin');
          localStorage.setItem('userId', data.user?.userId || userId);

          showMsg('Admin login successful!', { type: 'success' });
          window.location.href = 'admin-dashboard.html';

        } catch (err) {
          console.error(err);
          showMsg('Network or server error during admin login', { type: 'error' });
        }
      });
    }

    function init() {
      showLogin();
      setupEnterKeySupport();
    }
    
    init();