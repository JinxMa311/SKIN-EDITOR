// src/main.jsx
import React from 'react';
import ReactDOM from 'react-dom/client';
//import 'bootstrap/dist/css/bootstrap.min.css';
import './index.css';
import App from './App.jsx';
//import { StrictMode } from 'react'
//import { createRoot } from 'react-dom/client'

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);

//createRoot(document.getElementById('root')).render(
 // <StrictMode>
   // <App />
 // </StrictMode>,
//)
